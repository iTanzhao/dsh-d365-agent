/**
 * The single Dataverse egress.
 *
 * Every request passes four things: capability check against the environment's
 * policy, token acquisition, timeout + abort wiring, and the audit line.
 * A caller cannot ask for a request without naming the capability it performs,
 * so "which tool did this" never decides "was this allowed".
 */
import { DvError } from './errors.js'
import { firstLine } from './format.js'
import { resolveChunkSize } from './batch-policy.js'
import { assertCapability } from './policy.js'
import { getToken, invalidateToken } from './auth.js'
import { capabilityForWritePath } from './relationships.js'
import { capabilityForSecurityPath } from './security-entities.js'

const API_PATH = (env, api = 'data/v9.2') => `${String(env.url).replace(/\/+$/, '')}/api/${api}`

/**
 * Reject paths that `new URL` would normalize into a different resource.
 *
 * A path segment is built from validated pieces (record keys, identifiers), but
 * a `..` segment plus a fragment can turn `accounts(A)/../contacts(B)#` into a
 * `DELETE /contacts(B)`. No call site needs `..`, `#`, backslashes or encoded
 * separators in a path, so this is a cheap, absolute stop.
 * @param path - raw path text (before the base URL is prepended).
 */
function assertSafePath(path) {
  const text = String(path ?? '')
  let decoded = text
  try {
    decoded = decodeURIComponent(text)
  } catch {
    // Malformed escapes are never legitimate in a path we build.
  }
  if (/(^|\/)\.\.(\/|$)/.test(decoded) || /[#\\\s]/.test(text) || /%(2e|2f|23|5c)/i.test(text)) {
    throw new DvError(`请求路径包含不允许的片段：${text}`, {
      code: 'bad-path',
      hint: '这是插件内部的 bug（路径本应只由已校验的标识符拼成）；请报告这条错误，不要重试。',
    })
  }
}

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
  if (url.origin !== expected.origin || !/^\/api\/data\/v\d+\.\d+\//.test(url.pathname)) {
    throw new DvError('分页链接不属于当前环境。', {
      code: 'bad-args',
      hint: '只接受上一次 dv_query 返回的「下一页」链接（必须是当前环境 /api/data/v9.x/ 下的数据路径）。',
    })
  }
  if (url.username || url.password || url.hash) {
    throw new DvError('分页链接不能携带凭据或锚点。', { code: 'bad-args' })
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

/** Multipart `/batch` boundary quoted by a Content-Type header. */
function boundaryOf(contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType ?? ''))
  return match ? match[1] ?? match[2] : undefined
}

/** Lower-cased header map from a raw header block. */
function headerMap(block) {
  const headers = {}
  for (const line of String(block ?? '').split(/\r?\n/)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    headers[line.slice(0, index).trim().toLowerCase()] = line.slice(index + 1).trim()
  }
  return headers
}

/**
 * Parse a Dataverse `$batch` response (multipart/mixed).
 *
 * Each part carries its own HTTP response: a status line, headers, then an
 * optional JSON body. The whole batch answers 200 even when individual parts
 * fail, so the per-part status is the only honest source of success.
 *
 * Two fields matter for attribution: `contentId` (the `Content-ID` a server
 * echoes, which lets us map by id instead of by position) and `malformed`
 * (parts that did not look like an HTTP response at all — a dropped part would
 * make positional mapping lie about which request succeeded).
 * @returns { status, ok, data, text, contentId }[] in request order.
 */
export function parseBatchResponse(responseText, contentType) {
  const boundary = boundaryOf(contentType)
  if (!boundary) {
    throw new DvError('Dataverse 的批量响应缺少 multipart 边界。', {
      code: 'batch-unreadable',
      hint: '这通常意味着代理改写了响应；改用 detail 较小的批量重试。',
    })
  }
  const chunks = String(responseText).split(`--${boundary}`)
  const results = []
  let malformed = 0
  for (const raw of chunks) {
    const part = raw.trim()
    if (!part || part === '--') continue
    // Part headers (Content-Type: application/http …) end at the first blank line.
    const separator = part.search(/\r?\n\r?\n/)
    if (separator < 0) {
      malformed += 1
      continue
    }
    const partHeaders = headerMap(part.slice(0, separator))
    const inner = part.slice(separator).replace(/^\r?\n\r?\n/, '')
    const statusMatch = /^HTTP\/1\.1\s+(\d{3})/i.exec(inner.trim())
    if (!statusMatch) {
      malformed += 1
      continue
    }
    const status = Number(statusMatch[1])
    const afterStatus = inner.trim().slice(statusMatch[0].length)
    const bodySeparator = afterStatus.search(/\r?\n\r?\n/)
    const responseHeaders = headerMap(bodySeparator >= 0 ? afterStatus.slice(0, bodySeparator) : afterStatus)
    const text = bodySeparator >= 0 ? afterStatus.slice(bodySeparator).replace(/^\r?\n\r?\n/, '').trim() : ''
    let data
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = undefined
      }
    }
    results.push({
      status,
      ok: status >= 200 && status < 300,
      data,
      text,
      contentId: partHeaders['content-id'] ?? responseHeaders['content-id'] ?? '',
    })
  }
  results.malformed = malformed
  return results
}

/** Entity set name of a request path, e.g. `accounts(1)` → `accounts`. */
function entitySetOf(path) {
  const first = String(path ?? '').trim().replace(/^\/+/, '').split(/[/(?]/)[0]
  return first.toLowerCase()
}

/** Entity set named by a response's `@odata.context`, e.g. `#accounts/$entity`. */
function contextSetOf(data) {
  const context = data?.['@odata.context']
  if (typeof context !== 'string') return ''
  const match = /#([A-Za-z0-9_]+)(?:\(|\/|$)/.exec(context)
  return match ? match[1].toLowerCase() : ''
}

/** A row whose result cannot be tied to its request. */
function unknownRow(reason) {
  return {
    status: 0,
    ok: false,
    unknown: true,
    mapping: 'unknown',
    data: null,
    text: '',
    error: reason,
  }
}

/**
 * Tie each parsed sub-response to exactly one request.
 *
 * Preference: a `Content-ID` echoed by the server (id mapping survives a
 * reordered response). Fallback: positional order, but only after every part
 * is structurally sound and no part's `@odata.context` contradicts the request
 * that would be its position. Anything else returns `null` — the caller then
 * reports the whole chunk as unknown instead of guessing.
 */
function matchBatchChunk(chunk, part) {
  if ((part.malformed ?? 0) > 0) return null
  if (part.length !== chunk.length) return null

  const ids = part.map((item) => item.contentId).filter(Boolean)
  if (ids.length > 0) {
    if (ids.length !== part.length) return null
    if (new Set(ids).size !== ids.length) return null
    const byId = new Map(part.map((item) => [item.contentId, item]))
    const rows = chunk.map((_, index) => byId.get(`op-${index}`))
    if (rows.some((row) => !row)) return null
    return { rows: rows.map((row) => ({ ...row, mapping: 'content-id' })), mapping: 'content-id' }
  }

  for (let index = 0; index < chunk.length; index += 1) {
    const expected = entitySetOf(chunk[index].path)
    const actual = contextSetOf(part[index].data)
    if (expected && actual && expected !== actual) return null
  }
  return { rows: part.map((row) => ({ ...row, mapping: 'order-verified' })), mapping: 'order-verified' }
}

function opQueryString(query) {
  if (!query) return ''
  const params = new URLSearchParams()
  const entries = query instanceof URLSearchParams ? query : Object.entries(query)
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue
    params.append(key, String(value))
  }
  const text = params.toString()
  return text ? `?${text}` : ''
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
    const security = capabilityForSecurityPath(path, method)
    if (security && security !== capability) assertCapability(config.policy, envKey, security)

    const base = API_PATH(env, api)
    assertSafePath(path)
    const baseUrl = new URL(base)
    const url = new URL(`${base}/${String(path ?? '').replace(/^\/+/, '')}`)
    if (url.origin !== baseUrl.origin || !url.pathname.startsWith(`${baseUrl.pathname}/`)) {
      throw new DvError('请求越出了这个环境的服务根。', {
        code: 'bad-path',
        hint: '这是插件内部的 bug；请报告，不要重试。',
      })
    }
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
    let attempts = 0
    // A 401 can just mean the token cache is stale. Replaying is safe for reads;
    // for writes it is not — the request may have reached the server before the
    // rejection, and Dataverse has no idempotency key for create. Only GET/HEAD
    // are retried automatically; a write comes back as `auth-expired` so the
    // caller checks what actually landed instead of double-writing.
    const replayOn401 = method === 'GET' || method === 'HEAD'
    for (let attempt = 0; attempt < 2; attempt += 1) {
      attempts = attempt + 1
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
      if (response.status === 401 && attempt === 0 && replayOn401) {
        invalidateToken(this.runtime, envKey)
        continue
      }
      break
    }

    const durationMs = Date.now() - started
    let data
    try {
      data = binary ? text : text ? JSON.parse(text) : undefined
    } catch {
      data = undefined
    }
    const bodyText = Buffer.isBuffer(text) ? text.toString('utf8') : text
    await this.runtime.audit.record({
      env: envKey,
      tool: options.tool ?? 'gateway',
      capability,
      method,
      path: sent.path,
      status: response.status,
      ms: durationMs,
      plan: options.planId,
      ...(attempts > 1 ? { retried: true } : {}),
      ...(response.ok ? {} : { error: { code: data?.error?.code, line: firstLine(bodyText, 300) } }),
    })

    if (!response.ok) {
      if (response.status === 401) {
        throw new DvError(`Dataverse 拒绝凭据（401）：${firstLine(bodyText, 600)}`, {
          code: 'auth-expired',
          hint: replayOn401
            ? '读请求已刷新 token 重试过一次仍失败：检查密钥与条件访问策略，再 dv_env check。'
            : '写请求不会自动重试（可能已经到达服务端）。先 dv_env check 确认凭据，再用业务键核对是否已写入，不要直接重发。',
          detail: String(bodyText ?? '').slice(0, 8000),
        })
      }
      const serverMessage = data?.error?.message ?? String(bodyText ?? '').slice(0, 600)
      throw new DvError(
        `Dataverse 返回 ${response.status}${serverMessage ? `：${firstLine(serverMessage, 600)}` : ''}`,
        {
          code: 'dataverse-error',
          hint: statusHint(response.status, serverMessage),
          detail: String(bodyText ?? '').slice(0, 8000),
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
        // The budget ran out in the middle of this page. The page's nextLink
        // starts after the page, so following it would silently skip the rows
        // we just dropped: report an incomplete result instead of a fake link.
        nextLink = undefined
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
    return {
      // Same rule as getAll: a page truncated by the budget must not advertise
      // a continuation that skips the remainder.
      value,
      nextLink: remainingInPage > 0 ? undefined : more,
      truncated: remainingInPage > 0,
      remainingInPage,
      pageSize: rows.length,
    }
  }

  /**
   * Send several writes in one `$batch` round trip.
   *
   * Every operation is an independent request inside the batch — no change set
   * — because the confirmation card promises per-row results, and a change set
   * rolls the whole group back on one failure. Dataverse accepts up to 1,000
   * requests per batch but recommends far fewer, so chunks are sent one after
   * another; `onError: 'abort'` means "stop after the failing chunk", not
   * "roll back what was sent".
   *
   * @param envKey - environment key.
   * @param env - environment entry.
   * @param operations - `{ method, path, query, body, headers, capability }[]`.
   * @param options - `{ capability, signal, tool, planId, chunkSize, onError }`.
   * @returns per-operation `{ status, ok, data, text }` in request order.
   */
  async batch(envKey, env, operations, options = {}) {
    const {
      capability = 'data.write',
      signal,
      tool,
      planId,
      chunkSize,
      onError = 'continue',
    } = options
    if (!Array.isArray(operations) || operations.length === 0) return []

    const config = await this.runtime.cfg()
    // Caller-provided size wins; otherwise the install/config/environment
    // policy decides, so tuning never requires editing tool code.
    const size = Number.isInteger(chunkSize) && chunkSize > 0
      ? chunkSize
      : resolveChunkSize({ inline: this.runtime.inline, config, env })
    for (const op of operations) {
      const cap = op.capability ?? capability
      assertCapability(config.policy, envKey, cap)
      const extra = capabilityForWritePath(op.path, op.method ?? 'POST')
      if (extra && extra !== cap) assertCapability(config.policy, envKey, extra)
      const security = capabilityForSecurityPath(op.path, op.method ?? 'POST')
      if (security && security !== cap) assertCapability(config.policy, envKey, security)
    }

    const results = []
    for (let index = 0; index < operations.length; index += size) {
      const chunk = operations.slice(index, index + size)
      const part = await this.sendBatchChunk(envKey, env, chunk, { signal, tool, planId })
      const mapped = matchBatchChunk(chunk, part)
      if (!mapped) {
        // A multipart response that cannot be tied one-to-one to our requests
        // cannot be mapped by position without risking "row A failed, row B
        // succeeded" being attributed the wrong way round. Fail the whole
        // chunk closed: every op in it is reported unknown, never "ok".
        await this.runtime.audit.record({
          env: envKey,
          tool: tool ?? 'gateway',
          capability,
          method: 'POST',
          path: '$batch',
          status: 0,
          ms: 0,
          plan: planId,
          note: `batch parts=${part.length} requests=${chunk.length} malformed=${part.malformed ?? 0} contentId=${part.filter((item) => item.contentId).length}`,
        })
        results.push(...chunk.map(() => unknownRow(
          `批量响应无法与请求一一对应（返回 ${part.length} 段、坏段 ${part.malformed ?? 0} 个），段数与请求不一致，该块结果不可信；请先核对实际写入情况，不要直接重试。`,
        )))
      } else {
        results.push(...mapped.rows)
      }
      const unmappable = !mapped
      if (onError === 'abort' && (unmappable || mapped.rows.some((item) => !item.ok))) break
    }
    // Rows after an abort were never dispatched; say so instead of returning a
    // short array that each caller has to interpret as "unknown".
    if (results.length < operations.length) {
      for (let index = results.length; index < operations.length; index += 1) {
        results.push({
          status: 0,
          ok: false,
          skipped: true,
          data: null,
          text: '',
          error: '未发送（前面的块失败并中止）。',
        })
      }
    }
    return results
  }

  /** @private one multipart round trip, with one 401 retry and 429 backoff. */
  async sendBatchChunk(envKey, env, operations, options) {
    const base = API_PATH(env)
    const boundary = `batch_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
    const parts = operations.map((op, opIndex) => {
      assertSafePath(op.path)
      const safeLine = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
      const method = safeLine(op.method ?? 'POST')
      const path = safeLine(`${base}/${String(op.path ?? '').replace(/^\/+/, '')}${opQueryString(op.query)}`)
      // A stable id per request. Dataverse does not echo it today, but a server
      // (or proxy) that does lets the parser map by id instead of by position.
      const headers = { 'Content-ID': `op-${opIndex}`, ...(op.headers ?? {}) }
      const hasBody = op.body !== undefined
      if (hasBody && !Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json'
      }
      const lines = [method + ' ' + path + ' HTTP/1.1']
      for (const [key, value] of Object.entries(headers)) lines.push(`${safeLine(key)}: ${safeLine(value)}`)
      const body = hasBody ? JSON.stringify(op.body) : ''
      return `--${boundary}\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\n${lines.join('\r\n')}\r\n\r\n${body}\r\n`
    })
    const payload = `${parts.join('')}--${boundary}--\r\n`
    const timeoutMs = this.runtime.inline.timeoutMs ?? 60_000

    for (let attempt = 0; attempt < 3; attempt++) {
      const started = Date.now()
      const { signal: abortSignal, clear } = timeoutSignal(options.signal, timeoutMs)
      let response
      let text
      try {
        const token = await getToken(this.runtime, envKey, env)
        response = await this.runtime.fetch(`${base}/$batch`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'Content-Type': `multipart/mixed; boundary=${boundary}`,
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
          },
          body: payload,
          signal: abortSignal,
        })
        text = await response.text()
      } finally {
        clear()
      }

      if (response.status === 401) {
        await this.runtime.audit.record({
          env: envKey,
          tool: options.tool ?? 'gateway',
          capability: options.capability ?? 'data.write',
          method: 'POST',
          path: '$batch',
          status: response.status,
          ms: Date.now() - started,
          plan: options.planId,
          error: { code: 'auth-expired', line: firstLine(text, 300) },
        })
        throw new DvError(`批量请求被拒绝（401）：${firstLine(text, 600)}`, {
          code: 'auth-expired',
          hint: '批量写入不会自动重试（块内可能已部分执行）。先 dv_env check，再核对数据；不要直接重发整块。',
          detail: String(text ?? '').slice(0, 8000),
        })
      }
      if (response.status === 429 && attempt < 2) {
        const retryAfter = Number(response.headers?.get?.('retry-after') ?? 1)
        const waitMs = Math.min(Math.max(retryAfter, 1), 5) * 1000
        await new Promise((resolve) => setTimeout(resolve, waitMs))
        continue
      }

      if (!response.ok) {
        await this.runtime.audit.record({
          env: envKey,
          tool: options.tool ?? 'gateway',
          capability: options.capability ?? 'data.write',
          method: 'POST',
          path: '$batch',
          status: response.status,
          ms: Date.now() - started,
          plan: options.planId,
          error: { code: 'dataverse-error', line: firstLine(text, 300) },
        })
        throw new DvError(`Dataverse 返回 ${response.status}（批量请求）${text ? `：${firstLine(text, 600)}` : ''}`, {
          code: 'dataverse-error',
          hint: statusHint(response.status, text),
          detail: String(text ?? '').slice(0, 8000),
        })
      }

      const parsed = parseBatchResponse(text, response.headers?.get?.('content-type'))
      for (let index = 0; index < parsed.length; index++) {
        const result = parsed[index]
        const op = operations[index] ?? {}
        await this.runtime.audit.record({
          env: envKey,
          tool: options.tool ?? 'gateway',
          capability: op.capability ?? options.capability ?? 'data.write',
          method: op.method ?? 'POST',
          path: op.path ?? '',
          status: result.status,
          ms: Date.now() - started,
          plan: options.planId,
        })
      }
      return parsed
    }
    throw new DvError('批量请求在鉴权刷新后仍失败。', {
      code: 'batch-failed',
      hint: '检查该环境凭据与网络；重试或拆小批量。',
    })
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
