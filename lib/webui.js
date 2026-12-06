/**
 * Settings-page routes: the browser half of `dv_env` and the plan viewer.
 *
 * The page and the tools read and write the same files (`config.json`,
 * `secrets.json`, `plans/*.json`, `audit/*.jsonl`), so the page can never show
 * a state the agent does not see. Secrets never travel back to the browser:
 * the page learns only that one is configured and where it came from.
 *
 * Security boundary: the routes hang off the authenticated `/api` channel that
 * `ctx.connection.fetch` owns, and every mutating route additionally requires
 * the `x-d365-agent-write` header, which another site cannot send without a
 * CORS preflight these routes never answer. A present `Origin` must match the
 * Web server's own origin.
 */
import { access, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'

import { CLOUDS, getToken, invalidateToken, resolveEnvValue } from './auth.js'
import { CAPABILITIES } from './capabilities.js'
import { pathsOf, removeEnvironmentSecrets, saveEnvironmentSecrets } from './config.js'
import { DvError } from './errors.js'
import { effectiveCapabilities, setCapability } from './policy.js'
import { cancelPlan, listPlans, loadPlan, prunePlans, resolvePlan } from './plans.js'
import { localSkills, parseSkillFile, skillCatalog } from './skill.js'
import { assertDataverseUrl } from './tool-runtime.js'

const BASE = '/api/d365-agent'
const WRITE_HEADER = 'x-d365-agent-write'
const CLOUD_NAMES = Object.keys(CLOUDS)
const API_PATH = '/api/data/v9.2'

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function failure(error) {
  const code = error?.code ?? 'error'
  return json(400, { error: error?.message ?? String(error), code, hint: error?.hint })
}

async function fileExists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function assertUrl(url) {
  return assertDataverseUrl(url)
}

function assertKey(key) {
  const text = String(key ?? '').trim().toLowerCase()
  if (!/^[a-z0-9._-]+$/.test(text)) {
    throw new DvError(`环境 key 不能用：${key}`, { code: 'bad-key', hint: '用字母、数字、点、短横线。' })
  }
  return text
}

function normalizeExpiry(value) {
  if (value === undefined || value === null || value === '') return ''
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    throw new DvError(`无法解析到期日：${value}`, { code: 'bad-date', hint: '用 ISO 日期，例如 2027-01-31。' })
  }
  return date.toISOString()
}

/** Everything the page shows about one environment; never a secret value. */
async function envView(runtime, config, key) {
  const env = config.environments[key]
  const secret = await resolveEnvValue(runtime, key, env, 'clientSecret').catch(() => ({ source: 'missing' }))
  return {
    key,
    label: env.label ?? key,
    url: env.url ?? '',
    cloud: env.cloud ?? 'public',
    tenantId: env.tenantId ?? '',
    clientId: env.clientId ?? '',
    tenantIdEnv: env.tenantIdEnv ?? '',
    clientIdEnv: env.clientIdEnv ?? '',
    clientSecretEnv: env.clientSecretEnv ?? '',
    credentialExpiresAt: env.credentialExpiresAt ?? '',
    default: config.defaultEnvironment === key,
    secretConfigured: Boolean(secret?.value),
    secretSource: secret?.source ?? 'missing',
    capabilities: Object.fromEntries(effectiveCapabilities(config.policy, key).map((item) => [item.id, item.granted])),
  }
}

async function snapshot(runtime) {
  const config = await runtime.cfg()
  const environments = []
  for (const key of Object.keys(config.environments).sort()) {
    environments.push(await envView(runtime, config, key))
  }
  return {
    environments,
    defaultEnvironment: config.defaultEnvironment ?? '',
    dataDir: runtime.dataDir,
    secretsFile: pathsOf(runtime.dataDir).secretsFile,
    clouds: CLOUD_NAMES,
    capabilities: CAPABILITIES.map((item) => ({
      id: item.id,
      label: item.label,
      group: item.group,
      defaultOn: item.default === true,
    })),
  }
}

/** Save one environment (create or update), including its secret. */
async function saveEnvironment(runtime, body) {
  const key = assertKey(body?.environment?.key)
  const incoming = body?.environment ?? {}
  await runtime.updateConfig((next) => {
    const previous = next.environments[key] ?? {}
    const nextEnv = {
      ...previous,
      url: assertUrl(incoming.url ?? previous.url),
      label: String(incoming.label ?? previous.label ?? key),
      cloud: String(incoming.cloud ?? previous.cloud ?? 'public'),
      tenantId: String(incoming.tenantId ?? '').trim() || undefined,
      clientId: String(incoming.clientId ?? '').trim() || undefined,
      tenantIdEnv: String(incoming.tenantIdEnv ?? '').trim() || undefined,
      clientIdEnv: String(incoming.clientIdEnv ?? '').trim() || undefined,
      clientSecretEnv: String(incoming.clientSecretEnv ?? '').trim() || undefined,
      credentialExpiresAt: normalizeExpiry(incoming.credentialExpiresAt ?? previous.credentialExpiresAt) || undefined,
    }
    if (!CLOUD_NAMES.includes(nextEnv.cloud)) {
      throw new DvError(`未知云：${nextEnv.cloud}`, { code: 'unknown-cloud', hint: `可用：${CLOUD_NAMES.join(' / ')}。` })
    }
    next.environments[key] = nextEnv
    if (body?.defaultEnvironment || !next.defaultEnvironment) next.defaultEnvironment = key
  })
  if (typeof body?.clientSecret === 'string' && body.clientSecret !== '') {
    await saveEnvironmentSecrets(runtime.dataDir, key, { clientSecret: body.clientSecret })
  }
  if (body?.clearSecret) await saveEnvironmentSecrets(runtime.dataDir, key, { clientSecret: null })
  invalidateToken(runtime, key)
  return key
}

/** Resolve one environment by key for the routes. */
async function environmentOf(runtime, key) {
  const config = await runtime.cfg()
  const env = config.environments[key]
  if (!env) throw new DvError(`环境 ${key} 还没有登记。`, { code: 'environment-not-configured' })
  return { key, env, config }
}

/**
 * Identity check used by the page's "Test connection".
 *
 * Deliberately not routed through the capability gate: the point of the check
 * is to diagnose a broken credential, and a connectivity test that needs a
 * write grant (or any grant at all) would only obscure the failure.
 */
async function checkEnvironment(runtime, key) {
  const { env } = await environmentOf(runtime, key)
  // A hand-edited config could point at a non-Dataverse host; the save path
  // validates, the check path must too, or a Test click sends the token there.
  assertDataverseUrl(env.url)
  const base = String(env.url).replace(/\/+$/, '')
  const token = await getToken(runtime, key, env)
  const fetchJson = async (path) => {
    const response = await runtime.fetch(`${base}${API_PATH}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(runtime.inline.timeoutMs ?? 60_000),
    })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      const detail = body ? `：${body.slice(0, 300)}` : '。'
      throw new DvError(`Dataverse 返回 ${response.status} ${response.statusText}${detail}`, {
        code: 'dataverse-error',
        hint: response.status === 403
          ? '认证成功但应用用户没有权限：确认该组织里已创建 Application User 并分配角色。'
          : '检查环境 URL 是否为该组织的 Dataverse 地址，以及 $select 的列是否存在。',
      })
    }
    return response.json()
  }
  const who = await fetchJson('/WhoAmI')
  const orgId = who?.OrganizationId
  const userId = who?.UserId
  // WhoAmI proves the credential and the URL; the detail queries are cosmetic,
  // so a failure there must not turn a working credential into "连接失败".
  //
  // The organization row is read without $select: which organization columns
  // exist varies per deployment (`version`, `urlname` are rejected on some),
  // and a missing column fails the whole query. Version comes from the
  // RetrieveVersion function.
  const optional = async (path) => {
    try {
      return await fetchJson(path)
    } catch {
      return null
    }
  }
  const [orgs, user, roles, version] = await Promise.all([
    optional('/organizations?$top=1'),
    optional(`/systemusers(${userId})?$select=fullname,domainname,isdisabled,applicationid`),
    optional(`/systemusers(${userId})/systemuserroles_association?$select=name`),
    optional('/RetrieveVersion'),
  ])
  const org = orgs?.value?.[0]
  return {
    organization: org?.name ?? `（组织 id ${orgId}）`,
    version: version?.Version ?? '',
    urlname: '',
    applicationUser: user?.applicationid ? '是（应用用户）' : '否（普通用户）',
    fullname: user?.fullname ?? '',
    domainname: user?.domainname ?? '',
    disabled: user?.isdisabled === true,
    roles: (roles?.value ?? []).map((role) => role.name),
  }
}

/** Compact, non-secret summary of a pending plan. */
function planSummary(plan) {
  const payload = plan.payload ?? {}
  if (plan.kind === 'batch-write') {
    return `${payload.records?.length ?? 0} 条记录`
  }
  if (plan.kind === 'full-list-delete') {
    return `筛选 ${payload.filter ?? '(根)'}，上限 ${payload.cap} 条`
  }
  if (plan.kind === 'metadata') {
    return `${payload.operations?.length ?? 0} 个元数据变更`
  }
  if (plan.kind === 'wd') {
    return `${payload.content?.length ?? 0} 字节 Web 资源`
  }
  return ''
}

/**
 * What a plan would actually write, for the settings page. Long payloads are
 * cut here on purpose: the card the agent shows can be short, but a person
 * reviewing a plan from this page should see the real content, not a teaser.
 */
function planPreview(plan) {
  const payload = plan.payload ?? {}
  if (plan.kind === 'batch-write') {
    const records = payload.records ?? []
    const links = payload.links ?? []
    return {
      set: payload.set,
      creates: records.filter((record) => !record.id).length,
      updates: records.filter((record) => record.id).length,
      shown: Math.min(records.length, 200),
      total: records.length,
      records: records.slice(0, 200).map((record) => ({ index: record.index, id: record.id ?? null, values: record.values })),
      links: links.slice(0, 200).map((link) => ({
        action: link.action,
        entity: link.entity,
        id: link.id,
        relationship: link.relationship,
        targetEntity: link.targetEntity,
        targetId: link.targetId,
      })),
      linksShown: Math.min(links.length, 200),
      linksTotal: links.length,
    }
  }
  if (plan.kind === 'write') {
    return {
      action: payload.action,
      set: payload.set,
      entity: payload.entity,
      recordId: payload.recordId ?? null,
      values: payload.values ?? null,
      targetEntity: payload.targetEntity ?? null,
      targetId: payload.targetId ?? null,
      relationship: payload.relationship ?? null,
    }
  }
  if (plan.kind === 'full-list-delete') {
    const records = payload.records ?? []
    return {
      entity: payload.entity,
      filter: payload.filter ?? '(根)',
      cap: payload.cap,
      shown: Math.min(records.length, 500),
      total: records.length,
      records: records.slice(0, 500).map((record) => ({ id: record.id, name: record.name ?? '' })),
    }
  }
  if (plan.kind === 'metadata') return { operations: payload.operations ?? [] }
  if (plan.kind === 'wd') return { name: payload.name, type: payload.type, bytes: payload.content?.length ?? 0 }
  return {}
}

/** One row of the plans page (no payload). */
function planRow(plan) {
  return {
    id: plan.id,
    kind: plan.kind,
    status: plan.status,
    env: plan.env,
    at: plan.at,
    expiresAt: plan.expiresAt,
    summary: planSummary(plan),
  }
}

/** Plans a person can still act on: cancel or mark as checked. */
async function actionablePlans(runtime) {
  const all = await listPlans(runtime)
  const rank = (plan) => (['executing', 'unknown', 'pending'].includes(plan.status) ? 0 : 1)
  // Plans that still need a person come first; finished plans stay listed so
  // the "逐条结果在设置页查看" pointer really shows their outcome.
  return all
    .filter((plan) => plan.status !== 'cancelled')
    .sort((a, b) => rank(a) - rank(b) || String(b.finishedAt ?? b.at).localeCompare(String(a.finishedAt ?? a.at)))
    .slice(0, 150)
}

/** Last N audit rows, newest first. */
async function recentAudit(runtime, limit = 100) {
  const dir = join(runtime.dataDir, 'audit')
  let names = []
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.jsonl')).sort().reverse()
  } catch {
    return []
  }
  const rows = []
  for (const name of names) {
    let text = ''
    try {
      text = await readFile(join(dir, name), 'utf8')
    } catch {
      continue
    }
    const lines = text.split('\n').filter(Boolean)
    for (let index = lines.length - 1; index >= 0 && rows.length < limit; index -= 1) {
      try {
        rows.push(...[JSON.parse(lines[index])])
      } catch {
        // A torn line from a crashed write is skipped.
      }
    }
    if (rows.length >= limit) break
  }
  return rows
}

/**
 * Register the settings routes on the authenticated `/api` channel.
 * @param {object} options - { runtime, connection, origin }
 * @returns {Array<() => void>} disposers, one per route.
 */
export function registerRoutes({ runtime, connection, origin }) {
  if (!connection?.fetch || typeof connection.fetch.register !== 'function') return []

  const sameOrigin = (request) => {
    const source = request.headers.get('origin')
    if (!source) return true
    try {
      const host = new URL(source).host
      if (origin) return host === new URL(origin).host
      return false
    } catch {
      return false
    }
  }
  const guard = (request) => {
    if (!sameOrigin(request)) {
      return json(403, { error: '请求来源不匹配。', code: 'origin-mismatch', hint: '从本机 Web UI 的配置页操作。' })
    }
    if (request.headers.get(WRITE_HEADER) !== '1') {
      return json(400, { error: '缺少写请求头。', code: 'missing-write-header', hint: '从配置页操作。' })
    }
    return null
  }

  const disposers = []

  disposers.push(connection.fetch.register({
    path: `${BASE}/config`,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        if (request.method === 'GET') {
          return json(200, { config: await snapshot(runtime) })
        }
        const blocked = guard(request)
        if (blocked) return blocked
        const body = await request.json().catch(() => {
          throw new DvError('请求体不是合法 JSON。', { code: 'bad-json' })
        })
        if (body?.action === 'remove') {
          const key = assertKey(body.environment)
          await runtime.updateConfig((next) => {
            if (!next.environments[key]) {
              throw new DvError(`环境 ${key} 不存在。`, { code: 'environment-not-configured' })
            }
            delete next.environments[key]
            // Grants belong to the environment: keeping them would silently
            // re-arm every capability if the same key is re-created later.
            if (next.policy && typeof next.policy === 'object') {
              const granted = next.policy.environments ?? next.policy
              delete granted[key]
              if (Object.keys(next.environments ?? {}).length === 0 && next.policy.environments) next.policy.environments = {}
            }
            if (next.defaultEnvironment === key) next.defaultEnvironment = Object.keys(next.environments)[0] ?? ''
          })
          // A deleted environment must not leave an orphaned credential behind, nor
          // a pending plan that still names it: both would outlive the thing they
          // were created for and surprise the next person who looks.
          const cleared = await removeEnvironmentSecrets(runtime.dataDir, key)
          let cancelled = 0
          for (const plan of await listPlans(runtime, { env: key, status: 'pending' })) {
            try {
              await cancelPlan(runtime, plan.id, 'environment removed')
              cancelled += 1
            } catch {
              // A plan that an executor took a moment ago is no longer ours to
              // cancel; leaving it is safer than overwriting the runner's state.
            }
          }
          invalidateToken(runtime, key)
          await runtime.audit.record({
            ts: new Date().toISOString(),
            tool: 'settings-page',
            action: 'remove-environment',
            env: key,
            message: `credentials-cleared=${cleared} pending-plans-cancelled=${cancelled}`,
          })
          return json(200, { config: await snapshot(runtime) })
        }
        if (body?.action === 'set-permission') {
          const key = assertKey(body.environment)
          const capability = CAPABILITIES.find((item) => item.id === body.capability)
          if (!capability) {
            throw new DvError(`未知操作类：${body.capability ?? '（缺失）'}`, { code: 'unknown-capability' })
          }
          await runtime.updateConfig((next) => {
            next.policy = setCapability(next.policy, key, capability.id, body.enabled === true)
          })
          await runtime.audit.record({
            ts: new Date().toISOString(),
            tool: 'settings-page',
            action: 'set-permission',
            env: key,
            message: `${capability.id}=${body.enabled === true}`,
          })
          return json(200, { config: await snapshot(runtime) })
        }
        // Default path: save one environment (create when new).
        const key = await saveEnvironment(runtime, body)
        await runtime.audit.record({ ts: new Date().toISOString(), tool: 'settings-page', action: 'save-environment', env: key })
        return json(200, { config: await snapshot(runtime), saved: key })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/check`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const blocked = guard(request)
        if (blocked) return blocked
        const body = await request.json().catch(() => ({}))
        const identity = await checkEnvironment(runtime, assertKey(body.environment))
        await runtime.audit.record({
          ts: new Date().toISOString(),
          tool: 'settings-page',
          action: 'check-connection',
          env: body.environment,
          message: `whoami ok: ${identity.domainname}`,
        })
        return json(200, { identity })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/plans`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async () => {
      try {
        // Housekeeping rides on the page load: plans are short-lived, so a week
        // of history is enough and the directory stops growing forever.
        await prunePlans(runtime).catch(() => {})
        return json(200, { plans: (await actionablePlans(runtime)).map(planRow) })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/plans/detail`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const blocked = guard(request)
        if (blocked) return blocked
        const body = await request.json().catch(() => ({}))
        const plan = await loadPlan(runtime, body.planId)
        return json(200, { plan: { ...planRow(plan), hash: plan.hash }, preview: planPreview(plan), result: plan.result ?? null })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/plans/resolve`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const blocked = guard(request)
        if (blocked) return blocked
        const body = await request.json().catch(() => ({}))
        const plan = await resolvePlan(runtime, body.planId, String(body.note ?? '').slice(0, 500))
        await runtime.audit.record({
          ts: new Date().toISOString(),
          tool: 'settings-page',
          action: 'plan-resolve',
          env: plan.env,
          planId: plan.id,
          message: String(body.note ?? '').slice(0, 500) || 'checked by hand',
        })
        return json(200, { plans: (await actionablePlans(runtime)).map(planRow) })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/plans/cancel`,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const blocked = guard(request)
        if (blocked) return blocked
        const body = await request.json().catch(() => ({}))
        const plan = await loadPlan(runtime, body.planId)
        // The lock inside cancelPlan makes "cancel" and "execute" mutually
        // exclusive: one of them wins, the other sees the other's status.
        await cancelPlan(runtime, plan.id, 'cancelled from the settings page')
        return json(200, { plans: (await actionablePlans(runtime)).map(planRow) })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/audit`,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const url = new URL(request.url)
        const requested = Math.trunc(Number(url.searchParams.get('limit') ?? 100) || 100)
        const limit = Math.min(Math.max(requested, 1), 500)
        return json(200, { entries: await recentAudit(runtime, limit) })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  disposers.push(connection.fetch.register({
    path: `${BASE}/skills`,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const config = await runtime.cfg()
        if (request.method === 'GET') {
          return json(200, { skills: skillCatalog(config, runtime.dataDir), dataDir: runtime.dataDir })
        }
        const blocked = guard(request)
        if (blocked) return blocked
        const body = await request.json().catch(() => ({}))
        // Validation reads the current catalog, but the write applies a *delta*
        // under the config lock: saving a stale snapshot would undo a permission
        // or a skill change made by another request in the meantime.
        let delta
        if (body?.action === 'toggle') {
          const target = skillCatalog(config, runtime.dataDir).find((item) => item.id === body.id)
          if (!target) throw new DvError(`未知技能：${body.id ?? '（缺失）'}`, { code: 'unknown-skill' })
          const id = target.id
          const enabled = body.enabled === true
          delta = (settings) => {
            const disabled = new Set(settings.disabled)
            if (enabled) disabled.delete(id)
            else disabled.add(id)
            settings.disabled = [...disabled]
          }
        } else if (body?.action === 'add') {
          // "Add" copies the picked file into <dataDir>/skills: the plugin owns
          // that copy (remove deletes it), and the user's original stays put.
          const path = String(body?.path ?? '').trim()
          const source = resolve(path)
          const folder = join(runtime.dataDir, 'skills')
          const localRoot = resolve(folder)
          const base = basename(source)
          if (!base.toLowerCase().endsWith('.md')) {
            throw new DvError(`不是 .md 文件：${base}`, { code: 'bad-skill-name' })
          }
          const content = await readFile(source, 'utf8').catch(() => null)
          if (content === null) {
            throw new DvError(`读不到技能文件：${path}`, { code: 'skill-unreadable' })
          }
          const parsed = parseSkillFile(content)
          if (!parsed.name || !parsed.description || !parsed.body) {
            throw new DvError(`技能文件缺少 frontmatter（name / description）或正文为空：${base}`, {
              code: 'skill-unreadable',
              hint: '文件开头需要 --- name: … description: … ---。',
            })
          }
          const target = join(folder, base)
          const inside = source === resolve(target)
          if (!inside) {
            if (await fileExists(target)) {
              const existing = await readFile(target, 'utf8').catch(() => '')
              if (existing !== content) {
                throw new DvError(`数据目录里已有同名文件：${base}`, {
                  code: 'skill-file-exists',
                  hint: '在列表里移除这一份，或把新文件改名后再添加。',
                })
              }
            } else {
              const clash = skillCatalog(config, runtime.dataDir).find((item) => item.id === parsed.name)
              if (clash) {
                throw new DvError(`技能 id 已存在：${parsed.name}（来源：${clash.source}）`, {
                  code: 'skill-id-conflict',
                  hint: '改一下文件里 frontmatter 的 name，或引用已有技能。',
                })
              }
              await mkdir(folder, { recursive: true })
              await writeFile(target, content, 'utf8')
            }
          }
          // The path now lives inside the data dir; or the file was already there.
          delta = (settings) => {
            settings.added = settings.added.filter((item) => resolve(item) !== source)
          }
        } else if (body?.action === 'upload') {
          // The browser picks a file and sends its text: keep the save inside
          // the data directory so the page cannot write anywhere else.
          const raw = String(body?.name ?? '').trim()
          const base = raw.split(/[\\/]/).pop() ?? ''
          const content = String(body?.content ?? '')
          if (!/^[\w.-]+\.md$/i.test(base) || raw !== base) {
            throw new DvError(`无效的技能文件名：${raw || '（缺失）'}`, {
              code: 'bad-skill-name',
              hint: '文件名必须是 .md，不含路径。',
            })
          }
          if (content.length > 256 * 1024) {
            throw new DvError('技能文件超过 256 KB。', { code: 'skill-too-large' })
          }
          const parsed = parseSkillFile(content)
          if (!parsed.name || !parsed.description || !parsed.body) {
            throw new DvError('技能文件缺少 frontmatter（name / description）或正文为空。', {
              code: 'skill-unreadable',
              hint: '文件开头需要 --- name: … description: … ---。',
            })
          }
          const clash = skillCatalog(config, runtime.dataDir).find((item) => item.id === parsed.name)
          if (clash && body?.overwrite !== true) {
            throw new DvError(`技能 id 已存在：${parsed.name}（来源：${clash.source}）`, {
              code: 'skill-id-conflict',
              hint: '改一下文件里 frontmatter 的 name，或引用已有技能。',
            })
          }
          const folder = join(runtime.dataDir, 'skills')
          const target = join(folder, base)
          if (body?.overwrite !== true && await fileExists(target)) {
            throw new DvError(`技能文件已存在：${base}`, {
              code: 'skill-file-exists',
              hint: '改名后再添加，或先在列表里移除旧技能。',
            })
          }
          await mkdir(folder, { recursive: true })
          await writeFile(target, content, 'utf8')
          delta = (settings) => {
            settings.added = settings.added.filter((item) => basename(item) !== base)
          }
        } else if (body?.action === 'remove') {
          const raw = String(body?.path ?? '').trim()
          const path = resolve(raw)
          const localRoot = resolve(runtime.dataDir, 'skills')
          // Remove deletes the plugin's copy inside <dataDir>/skills. The file the
          // user originally picked is never touched; legacy `added` paths outside
          // the folder are only dropped from the list.
          if (path.startsWith(`${localRoot}${sep}`) && /^[^/\\]+\.md$/i.test(basename(path))) {
            if (!await fileExists(path)) {
              throw new DvError(`技能文件不存在：${basename(path)}`, {
                code: 'skill-file-missing',
                hint: '刷新页面看当前技能列表；文件可能已被手动删除。',
              })
            }
            await unlink(path)
          }
          delta = (settings) => {
            settings.added = settings.added.filter((item) => resolve(item) !== path)
          }
        } else {
          throw new DvError(`未知操作：${body?.action ?? '（缺失）'}`, { code: 'unknown-action' })
        }
        const saved = await runtime.updateConfig((fresh) => delta(normalizeSkillSettings(fresh)))
        await runtime.audit.record({
          ts: new Date().toISOString(),
          tool: 'settings-page',
          action: `skill-${body?.action}`,
          message: body?.action === 'toggle'
            ? `${body.id}=${body.enabled === true}`
            : body?.action === 'upload' ? String(body?.name ?? '') : String(body?.path ?? ''),
        })
        return json(200, { skills: skillCatalog(saved, runtime.dataDir) })
      } catch (error) {
        return failure(error)
      }
    },
  }))

  return disposers
}

/** The `skills` block, created on demand so older config files keep working. */
function normalizeSkillSettings(config) {
  if (!config.skills || typeof config.skills !== 'object') {
    config.skills = { disabled: [], added: [] }
  }
  if (!Array.isArray(config.skills.disabled)) config.skills.disabled = []
  if (!Array.isArray(config.skills.added)) config.skills.added = []
  // `hidden` from the previous release is ignored: removed skills are deleted.
  delete config.skills.hidden
  return config.skills
}
