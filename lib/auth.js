/**
 * Environment authentication, v1: application user + client secret.
 *
 * One place resolves which credential an environment uses, in a fixed order:
 *   1. the value written in config.json            (tenantId / clientId / clientSecret)
 *   2. the value written in secrets.json           (0600, never echoed back)
 *   3. the environment variable named by `<kind>Env` in the environment entry
 *   4. D365_<ENV>_<KIND>                            e.g. D365_DEV_CLIENT_SECRET
 *   5. D365_<KIND>                                  e.g. D365_CLIENT_SECRET
 *
 * Tokens are cached in memory with a 60 s safety margin. A 401 from the gateway
 * invalidates the cache and is retried once; anything else is not retried, so a
 * revoked secret fails fast instead of hammering the login endpoint.
 *
 * Other methods (certificate assertion, delegated device-code login, ROPC) are
 * deliberately absent: the design fixed v1 to client credentials. The extension
 * point is `generateToken()` per environment once a second method is chosen.
 */
import { createHash } from 'node:crypto'
import { DvError } from './errors.js'
import { readSecrets } from './config.js'

/** Authority per cloud; the token endpoint hangs off it. */
export const CLOUDS = Object.freeze({
  public: 'https://login.microsoftonline.com',
  usgovernment: 'https://login.microsoftonline.us',
  dod: 'https://login.microsoftonline.us',
  china: 'https://login.chinacloudapi.cn',
})

const ENV_SUFFIX = { tenantId: 'TENANT_ID', clientId: 'CLIENT_ID', clientSecret: 'CLIENT_SECRET' }

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function secretsLookup(secrets, envKey, kind) {
  const envs = secrets?.environments
  if (!envs) return undefined
  const direct = nonEmpty(envs[envKey]?.[kind])
  if (direct) return direct
  const lower = String(envKey).toLowerCase()
  for (const [k, v] of Object.entries(envs)) {
    if (k.toLowerCase() === lower) {
      const val = nonEmpty(v?.[kind])
      if (val) return val
    }
  }
  return undefined
}

async function cachedSecrets(runtime) {
  if (runtime?._secretsCache !== undefined) return runtime._secretsCache
  const loaded = await readSecrets(runtime.dataDir)
  if (runtime) runtime._secretsCache = loaded
  return loaded
}

export function invalidateSecretsCache(runtime) {
  if (runtime) runtime._secretsCache = undefined
}

/**
 * Resolve one credential value for an environment, following the order above.
 * @returns { value: string|undefined, source: string }.
 */
export async function resolveEnvValue(runtime, envKey, env, kind, { secrets } = {}) {
  const inline = nonEmpty(env?.[kind])
  if (inline) return { value: inline, source: 'config' }

  const sec = secrets ?? await cachedSecrets(runtime)
  const fromSecrets = secretsLookup(sec, envKey, kind)
  if (fromSecrets) return { value: fromSecrets, source: 'secrets' }

  const named = nonEmpty(env?.[`${kind}Env`])
  if (named) {
    const fromName = nonEmpty(process.env[named])
    if (fromName) return { value: fromName, source: `env:${named}` }
  }

  const envKeyUpper = envKey.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  const scoped = nonEmpty(process.env[`D365_${envKeyUpper}_${ENV_SUFFIX[kind]}`])
  if (scoped) return { value: scoped, source: `env:D365_${envKeyUpper}_${ENV_SUFFIX[kind]}` }

  const shared = nonEmpty(process.env[`D365_${ENV_SUFFIX[kind]}`])
  if (shared) return { value: shared, source: `env:D365_${ENV_SUFFIX[kind]}` }

  return { value: undefined, source: 'missing' }
}

/** Authority URL for an environment's cloud, refusing unknown clouds. */
export function authorityFor(env) {
  const cloud = env?.cloud ?? 'public'
  const authority = CLOUDS[cloud]
  if (!authority) {
    throw new DvError(`未知云 ${cloud}`, {
      code: 'unknown-cloud',
      hint: 'cloud 只支持 public / usgovernment / dod / china。',
    })
  }
  return authority
}

function tokenFingerprint(env, tenantId, clientId, clientSecret = '') {
  // Include a digest of the secret so rotating it invalidates the cached token
  // immediately instead of waiting for the old one to expire or a 401.
  const secretTag = createHash('sha256').update(String(clientSecret)).digest('hex').slice(0, 12)
  return [env.url, env.cloud ?? 'public', tenantId, clientId, secretTag].join('|')
}

/** Invalidate the cached token after a 401; also drop a grant that is in flight. */
export function invalidateToken(runtime, envKey) {
  const key = String(envKey).toLowerCase()
  runtime.tokenCache.delete(key)
  runtime.tokenCache.delete(envKey)
  invalidateSecretsCache(runtime)
  for (const k of [...runtime.tokenInflight.keys()]) {
    if (k.startsWith(`${key}|`) || k.startsWith(`${envKey}|`)) runtime.tokenInflight.delete(k)
  }
}

/** Translate an AADSTS failure into a sentence the person can act on. */
function translateAuthError(body, env) {
  const text = String(body?.error_description ?? body?.error ?? 'unknown error')
  if (text.includes('AADSTS7000222')) {
    return new DvError('客户端密钥已过期或即将失效。', {
      code: 'credential-expired',
      hint: `环境 ${env.environment}: 在 Entra 里更新应用密钥，然后发到配置页的「客户端密钥」和到期日。`,
    })
  }
  if (text.includes('AADSTS7000215')) {
    return new DvError('客户端密钥无效。', {
      code: 'credential-invalid',
      hint: '检查该环境的 clientSecret 是否复制完整、是否属于同一个应用注册。',
    })
  }
  if (text.includes('AADSTS700016')) {
    return new DvError('应用在该租户里不存在。', {
      code: 'app-not-found',
      hint: '检查 tenantId 与 clientId 是否属于同一租户，并确认应用已在该租户注册。',
    })
  }
  if (text.includes('AADSTS7000112')) {
    return new DvError('应用已被禁用。', {
      code: 'app-disabled',
      hint: '在 Entra ID 中启用该应用，或改用另一个应用注册。',
    })
  }
  return new DvError(`认证失败：${text.slice(0, 220)}`, {
    code: 'auth-failed',
    hint: '检查该环境的 tenantId / clientId / clientSecret，以及应用是否被条件访问策略阻止。',
    detail: text.slice(0, 2000),
  })
}

/**
 * Get an access token for the environment, using the in-memory cache.
 * @param runtime - plugin runtime (dataDir, tokenCache, fetch, inline config).
 * @param envKey - environment key.
 * @param env - the environment entry ({ url, cloud, tenantId... }).
 */
export async function getToken(runtime, envKey, env, { force = false } = {}) {
  const secrets = await cachedSecrets(runtime)
  const [tenantIdResolved, clientIdResolved, secretResolved] = await Promise.all([
    resolveEnvValue(runtime, envKey, env, 'tenantId', { secrets }),
    resolveEnvValue(runtime, envKey, env, 'clientId', { secrets }),
    resolveEnvValue(runtime, envKey, env, 'clientSecret', { secrets }),
  ])
  const missing = []
  if (!tenantIdResolved.value) missing.push('tenantId')
  if (!clientIdResolved.value) missing.push('clientId')
  if (!secretResolved.value) missing.push('clientSecret')
  if (missing.length > 0) {
    throw new DvError(`环境 ${envKey} 缺少凭据：${missing.join('、')}。`, {
      code: 'credential-missing',
      hint: '在配置页补齐字段，或设置对应的环境变量后再试。',
    })
  }

  const fingerprint = tokenFingerprint(env, tenantIdResolved.value, clientIdResolved.value, secretResolved.value)
  const cached = runtime.tokenCache.get(envKey)
  if (!force && cached && cached.fingerprint === fingerprint && cached.expiresAt - Date.now() > 60_000) {
    return cached.accessToken
  }

  // One cold cache used to mean one token request per concurrent call — a
  // fan-out of four tools cost four grants against the same credentials. Share
  // the in-flight promise instead. `force` bypasses the cache, not the merge.
  const inflightKey = `${envKey}|${fingerprint}`
  const inflight = runtime.tokenInflight.get(inflightKey)
  if (inflight) return inflight

  const authority = authorityFor(env)
  const url = `${authority}/${tenantIdResolved.value}/oauth2/v2.0/token`
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientIdResolved.value,
    client_secret: secretResolved.value,
    scope: `${String(env.url).replace(/\/+$/, '')}/.default`,
  })

  const request = (async () => {
    const timeoutMs = runtime.inline.timeoutMs ?? 60_000
    const response = await runtime.fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    })
    let payload
    try {
      payload = await response.json()
    } catch {
      payload = {}
    }
    if (!response.ok || !payload.access_token) {
      throw translateAuthError(payload, { ...env, environment: envKey })
    }
    const expiresAt = Date.now() + Number(payload.expires_in ?? 3600) * 1000
    runtime.tokenCache.set(envKey, { accessToken: payload.access_token, expiresAt, fingerprint })
    return payload.access_token
  })()

  runtime.tokenInflight.set(inflightKey, request)
  try {
    return await request
  } finally {
    if (runtime.tokenInflight.get(inflightKey) === request) runtime.tokenInflight.delete(inflightKey)
  }
}
