/**
 * The single Dataverse egress.
 *
 * Every request passes four things: capability check against the environment's
 * policy, token acquisition, timeout + abort wiring, and the audit line.
 * A caller cannot ask for a request without naming the capability it performs,
 * so "which tool did this" never decides "was this allowed".
 */
import { DvError } from './errors.js'
import { assertCapability } from './policy.js'
import { getToken, invalidateToken } from './auth.js'
import { capabilityForWritePath } from './relationships.js'

const API_PATH = (env, api = 'data/v9.2') => `${String(env.url).replace(/\/+$/, '')}/api/${api}`

/**
 * A page link must point back into this environment's service root.
 *
 * `@odata.nextLink` is a full URL supplied by the server (or a proxy). Following
 * it blindly with the bearer token would hand the token to whatever origin the
 * link names, so both the internal pager and the caller-supplied `page=` path
 * go through this check.
 * @param env - environment entry with `url`.
 * @param link - absolute URL string.
 * @returns URL
 */
export function assertLinkBelongsTo(env, link) {
  const expected = new URL(String(env.url).replace(/\/+$/, ''))
  let url
  try {
    url = new URL(String(link))
  } catch {
    throw new DvError('分页链接不是有效 URL。', {
      code: 'bad-args',
      hint: '只接受上一次 dv_query 返回的「下一页」链接。',
    })
  }
  if (url.origin !== expected.origin || !url.pathname.startsWith('/api/')) {
    throw new DvError('分页链接不属于当前环境。', {
      code: 'bad-args',
      hint: '只接受上一次 dv_query 返回的「下一页」链接。',
    })
  }
  if (url.username || url.password) {
    throw new DvError('分页链接不能携带凭据。', { code: 'bad-args' })
  }
  return url
}

/** Add a hint for the search service's own "disabled by admin" answer. */
function searchHint(serverMessage) {
  if (/Relevance Search API is currently disabled/i.test(serverMessage)) {
    return '相关性搜索在该环境未开启：设置 → 系统设置 → 常规 → 启用相关性搜索（Dataverse 搜索），开启后再试。'
  }
  return undefined
}

function timeoutSignal(parent, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  timer.unref?.()
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason)
    else parent.addEventListener('abort', () => controller.abort(parent.reason), { once: true })
  }
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function statusHint(status, serverMessage) {
  const extra = searchHint(serverMessage)
  if (extra) return extra
  if (status === 401) return 'token 被拒绝：检查密钥是否过期，或应用是否被条件访问策略阻止。'
  if (status === 403) return '应用用户在该环境缺少对应权限，或操作类未开启；检查角色与权限矩阵。'
  if (status === 404) return '表名、记录或元数据对象不存在；先用 dv_metadata_read 确认。'
  if (status === 400 && /invalid property|not found/i.test(serverMessage)) return '字段名可能拼写错误；先用 dv_metadata_read 查列名。'
  if (status === 412) return '记录已被他人修改；重新读取后再提交。'
  if (status === 429) return '请求被限流；稍后重试或缩小查询范围。'
  return '查看 dv_whoami 和该环境的权限矩阵，确认身份与操作类。'
}

export class Gateway {
  /** @param runtime - plugin runtime. */
  constructor(runtime) {
    this.runtime = runtime
  }

  /**
   * Send one request.
   * @param envKey - environment key.
   * @param env - environment entry.
   * @param options - { method, path, query, body, capability, headers, signal, accept }.
   * @returns { status, headers, data, text }.
   */
  async request(envKey, env, options) {
    const {
      method = 'GET',
      path,
      query,
      body,
      capability,
      headers = {},
      signal,
      api = 'data/v9.2',
      accept = 'application/json',
      rawBody,
      binary = false,
    } = options ?? {}
    if (!capability) {
      throw new DvError('内部错误：请求没有声明操作类。', {
        code: 'capability-required',
        hint: '这是插件的 bug；请报告。',
      })
    }
    const config = await this.runtime.cfg()
    assertCapability(config.policy, envKey, capability)
    // Backstop for callers that express a security change as an association
    // (`dv_write associate systemuserroles_association` and friends): the path
    // decides the class, not the tool that built the request.
    const extra = capabilityForWritePath(path, method)
    if (extra && extra !== capability) assertCapability(config.policy, envKey, extra)

    const base = API_PATH(env, api)
    const url = new URL(`${base}/${String(path ?? '').replace(/^\/+/, '')}`)
    if (query) {
      // Undefined must never reach the wire: `$filter=undefined` is a 400 that
      // looks like a column mistake, not a caller mistake.
      const entries = query instanceof URLSearchParams ? query : Object.entries(query)
      for (const [key, value] of entries) {
        if (value === undefined || value === null) continue
        url.searchParams.append(key, String(value))
      }
    }

    const timeoutMs = this.runtime.inline.timeoutMs ?? 60_000
    const started = Date.now()
    const sent = { method, path: url.pathname.replace(/^\/api\/[^/]+\/[^/]+\//, ''), status: 0 }

    let response
    let text
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await getToken(this.runtime, envKey, env, { force: attempt > 0 })
      const { signal: abortSignal, clear } = timeoutSignal(signal, timeoutMs)
      try {
        response = await this.runtime.fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: accept,
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            ...(body === undefined && rawBody === undefined
              ? {}
              : { 'Content-Type': rawBody === undefined ? 'application/json' : 'application/octet-stream' }),
            ...headers,
          },
          body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
          signal: abortSignal,
        })
        text = binary ? Buffer.from(await response.arrayBuffer()) : await response.text()
      } finally {
        clear()
      }
      sent.status = response.status
      if (response.status === 401 && attempt === 0) {
        invalidateToken(this.runtime, envKey)
        continue
      }
      break
    }

    const durationMs = Date.now() - started
    await this.runtime.audit.record({
      env: envKey,
      tool: options.tool ?? 'gateway',
      capability,
      method,
      path: sent.path,
      status: response.status,
      ms: durationMs,
      plan: options.planId,
    })

    let data
    try {
      data = binary ? text : text ? JSON.parse(text) : undefined
    } catch {
      data = undefined
    }

    if (!response.ok) {
      const bodyText = Buffer.isBuffer(text) ? text.toString('utf8') : text
      const serverMessage = data?.error?.message ?? String(bodyText ?? '').slice(0, 300)
      const serverCode = data?.error?.code
      throw new DvError(
        `Dataverse 返回 ${response.status}${serverMessage ? `：${serverMessage}` : ''}`,
        {
          code: 'dataverse-error',
          hint: statusHint(response.status, serverMessage),
          ...(serverCode === undefined ? {} : { cause: undefined }),
        },
      )
    }

    return { status: response.status, headers: response.headers, data, text }
  }

  /**
   * Follow `@odata.nextLink` until the page budget is spent.
   * @returns { value: any[], truncated: boolean }.
   */
  async getAll(envKey, env, path, options = {}) {
    const { query, maxRecords, capability = 'data.read', signal, tool } = options
    const config = await this.runtime.cfg()
    const cap = maxRecords ?? config.maxRecords ?? this.runtime.inline.maxRecords ?? 200
    const collected = []
    let truncated = false

    let page = await this.request(envKey, env, {
      path,
      query,
      capability,
      signal,
      tool,
      // Pin the server page to the caller's budget: without it the server may
      // return far more rows than the tool asked for (and no nextLink under
      // `$top`), which turns a small read into a large download.
      headers: { Prefer: `odata.maxpagesize=${cap}` },
    })
    let nextLink
    while (page) {
      const value = page.data?.value ?? []
      for (const record of value) {
        if (collected.length >= cap) {
          truncated = true
          break
        }
        collected.push(record)
      }
      if (truncated) {
        nextLink = page.data?.['@odata.nextLink']
        break
      }
      const next = page.data?.['@odata.nextLink']
      if (!next) break
      // Exactly filled the budget but the server has more rows: the next page is
      // still reachable, so this is a truncation with a continuation link.
      if (collected.length >= cap) {
        truncated = true
        nextLink = next
        break
      }
      nextLink = next
      const link = assertLinkBelongsTo(env, next)
      const { signal: abortSignal, clear } = timeoutSignal(signal, this.runtime.inline.timeoutMs ?? 60_000)
      try {
        const token = await getToken(this.runtime, envKey, env)
        const response = await this.runtime.fetch(link, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
          },
          signal: abortSignal,
        })
        const text = await response.text()
        if (!response.ok) {
          throw new DvError(`Dataverse 返回 ${response.status}：${text.slice(0, 300)}`, {
            code: 'dataverse-error',
            hint: statusHint(response.status, text),
          })
        }
        page = { data: text ? JSON.parse(text) : {} }
      } finally {
        clear()
      }
    }
    return { value: collected, truncated, nextLink: truncated ? nextLink : undefined }
  }

  /**
   * Fetch one page from an `@odata.nextLink` returned by `getAll`.
   *
   * The link is a full URL, so it must be pinned to this environment: a caller
   * (or a skill) that pastes a foreign URL must not be able to send the
   * environment's token to another origin.
   */
  async getPage(envKey, env, nextLink, options = {}) {
    const { maxRecords, capability = 'data.read', signal, tool } = options
    const config = await this.runtime.cfg()
    const cap = maxRecords ?? config.maxRecords ?? this.runtime.inline.maxRecords ?? 200
    assertCapability(config.policy, envKey, capability)

    const url = assertLinkBelongsTo(env, nextLink)

    const { signal: abortSignal, clear } = timeoutSignal(signal, this.runtime.inline.timeoutMs ?? 60_000)
    let response
    let text
    try {
      const token = await getToken(this.runtime, envKey, env)
      response = await this.runtime.fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        },
        signal: abortSignal,
      })
      text = await response.text()
    } finally {
      clear()
    }

    await this.runtime.audit.record({
      env: envKey,
      tool: tool ?? 'gateway',
      capability,
      method: 'GET',
      path: url.pathname.replace(/^\/api\/[^/]+\/[^/]+\//, ''),
      status: response.status,
      ms: 0,
    })

    if (!response.ok) {
      throw new DvError(`Dataverse 返回 ${response.status}：${text.slice(0, 300)}`, {
        code: 'dataverse-error',
        hint: statusHint(response.status, text),
      })
    }
    const data = text ? JSON.parse(text) : {}
    const rows = data.value ?? []
    const more = data['@odata.nextLink']
    const value = rows.slice(0, cap)
    // A page can arrive larger than the caller's budget (the link encodes the
    // page size of the query that produced it). Rows cut off here are NOT in
    // the next link — the next link starts after this page — so report the
    // remainder instead of returning a short array that looks complete.
    const remainingInPage = rows.length - value.length
    return { value, nextLink: more, truncated: remainingInPage > 0, remainingInPage, pageSize: rows.length }
  }

  /**
   * Count rows behind an OData filter.
   *
   * `notes`: Dataverse rejects `/$count?$filter=…` — the query options are applied to the
   * count primitive (`Edm.Int32`), so any column name fails with "Could not find a property
   * named 'x' on type 'Edm.Int32'". Use an aggregate instead, which takes the filter on the
   * collection itself.
   * @returns number.
   */
  async count(envKey, env, path, options = {}) {
    const { query, capability = 'data.read', signal, tool } = options
    const response = await this.request(envKey, env, {
      path: String(path).replace(/\/+$/, ''),
      query: { ...query, $apply: 'aggregate($count as count)' },
      capability,
      signal,
      tool,
    })
    const count = Number(response.data?.value?.[0]?.count)
    if (!Number.isFinite(count)) {
      throw new DvError('无法解析记录数。', { code: 'bad-count', hint: '重试或改用 dv_query sample 查看。' })
    }
    return count
  }
}
