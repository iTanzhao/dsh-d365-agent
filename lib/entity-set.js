/**
 * Entity-set resolution.
 *
 * Dataverse resource paths use the *entity set* name (`accounts`,
 * `opportunities`), which is NOT always the logical name plus an `s`:
 * `opportunity` -> `opportunities`, `lead` -> `leads`, and every custom
 * publisher prefix keeps its own plural. Guessing produced silent 404s and, for
 * writes, sibling calls against the wrong path. Resolve once through metadata
 * and cache the answer for the process lifetime.
 */
import { DvError } from './errors.js'
import { assertEntityName } from './format.js'
import { clearMetaCache, getMeta, metaKey, setMeta } from './meta-cache.js'

/** Drop cached mappings (tests, or after metadata changes). */
export function clearEntitySetCache() {
  clearMetaCache()
}

function quote(value) {
  return String(value).replace(/'/g, "''")
}

/** Plausible logical names behind a collection name (`accounts` -> `account`). */
function singularCandidates(value) {
  const lower = String(value).toLowerCase()
  const out = []
  if (lower.endsWith('ies')) out.push(`${lower.slice(0, -3)}y`)
  if (lower.endsWith('ses')) out.push(lower.slice(0, -2))
  if (lower.endsWith('s')) out.push(lower.slice(0, -1))
  return out
}

/**
 * Look a table up in metadata.
 *
 * Key-based addressing comes first: several deployments reject `$filter` on
 * `EntityDefinitions` outright (`0x80060888 The query parameter is not
 * supported`) while `EntityDefinitions(LogicalName='x')` is always allowed.
 * The filter form stays as a fallback for the other direction (a collection
 * name we could not singularize) and for deployments that do accept it.
 */
async function lookup(runtime, envKey, env, field, value, options, select = 'LogicalName,EntitySetName', mode = 'full') {
  const ask = (target) => runtime.gateway.request(envKey, env, target)
  const byKey = async (logical) => {
    const response = await ask({
      path: `EntityDefinitions(LogicalName='${quote(logical)}')`,
      query: { $select: select },
      capability: 'metadata.read',
      signal: options.signal,
      tool: options.tool ?? 'entity-set',
    })
    return response?.data?.value?.[0] ?? response?.data
  }

  if (field === 'LogicalName') {
    // mode 'exact' answers one question only: does a table have exactly this
    // logical name? Callers run it before the set-name lookup so a collection
    // name never loses to a same-spelled logical name of another table.
    const exactOnly = mode === 'exact'
    for (const candidate of exactOnly ? [value] : [value, ...singularCandidates(value)]) {
      try {
        const row = await byKey(candidate)
        if (row?.LogicalName) return row
      } catch (error) {
        // 400/404 means "no table under that name": keep trying, the filter
        // fallback below still answers for set names.
        if (!/^Dataverse 返回 (400|404)/.test(String(error?.message ?? ''))) throw error
      }
    }
  }

  if (mode === 'exact') return undefined

  try {
    const response = await ask({
      path: 'EntityDefinitions',
      query: {
        $select: select,
        $filter: `${field} eq '${quote(value)}'`,
        $top: '1',
      },
      capability: 'metadata.read',
      signal: options.signal,
      tool: options.tool ?? 'entity-set',
    })
    return response?.data?.value?.[0]
  } catch (error) {
    // Filtering on EntitySetName is the fallback; if the deployment rejects the
    // filter the answer is "not found here", not a failure of the caller.
    if (field === 'EntitySetName' && /^Dataverse 返回 400/.test(String(error?.message ?? ''))) return undefined
    throw error
  }
}

function lookupWithSelect(runtime, envKey, env, field, value, select, options, mode) {
  return lookup(runtime, envKey, env, field, value, options, select, mode)
}

/** Cache keys include the org URL: changing an environment's URL must not
 * reuse the previous organization's metadata for the TTL window. */
function orgOf(env) {
  return String(env?.url ?? '').trim().toLowerCase()
}

/**
 * Resolve a logical name or a collection name to the entity set name.
 *
 * @param runtime - the tool runtime.
 * @param envKey - environment key.
 * @param env - environment descriptor.
 * @param name - logical name (`opportunity`) or set name (`opportunities`).
 * @param options - `{ signal, tool }`.
 */
export async function resolveEntitySet(runtime, envKey, env, name, options = {}) {
  const input = assertEntityName(name)
  const lower = input.toLowerCase()
  const cacheKey = metaKey(envKey, orgOf(env), 'entity-set', lower)
  const cached = getMeta(cacheKey)
  if (cached) return cached

  // 1. the logical name exactly as typed;
  let row = await lookup(runtime, envKey, env, 'LogicalName', lower, options, 'LogicalName,EntitySetName', 'exact')
  if (!row) {
    // 2. a collection name whose singular is a logical name. Accept it only if
    //    it resolves back to the same set; otherwise a table that merely looks
    //    like another table's collection name would win.
    const candidate = await lookup(runtime, envKey, env, 'LogicalName', lower, options)
    if (candidate && String(candidate.EntitySetName ?? '').toLowerCase() === lower) row = candidate
  }
  // 3. a collection name: ask metadata for the set itself, then fall back.
  if (!row) row = await lookup(runtime, envKey, env, 'EntitySetName', lower, options)
  if (!row) row = await lookup(runtime, envKey, env, 'LogicalName', lower, options)
  const set = row?.EntitySetName
  if (!set) {
    throw new DvError(`无法从元数据解析 \`${input}\` 对应的实体集名。`, {
      code: 'entity-not-found',
      hint: '确认表或集合名拼写正确；也可以用 dv_metadata_read resource=entities 查看 LogicalName 与 EntitySetName。',
    })
  }
  // Remember both spellings so `opportunity` and `opportunities` hit one entry.
  const ttl = runtime.inline?.entitySetTtlMs ?? undefined
  setMeta(cacheKey, set, ttl)
  setMeta(metaKey(envKey, orgOf(env), 'entity-set', set.toLowerCase()), set, ttl)
  if (row.LogicalName) setMeta(metaKey(envKey, orgOf(env), 'entity-set', String(row.LogicalName).toLowerCase()), set, ttl)
  return set
}

/** Columns a write needs to read a created row's id back from the service. */
const IDENTITY_SELECT = 'LogicalName,EntitySetName,PrimaryIdAttribute'

/**
 * Resolve logical name, entity set and primary key in one cached lookup.
 * @returns {{ logical: string, set: string, idName: string }}
 */
export async function resolveEntityInfo(runtime, envKey, env, name, options = {}) {
  const input = assertEntityName(name)
  const lower = input.toLowerCase()
  const cacheKey = metaKey(envKey, orgOf(env), 'entity-info', lower)
  const cached = getMeta(cacheKey)
  if (cached) return cached

  const row = (await lookupWithSelect(runtime, envKey, env, 'LogicalName', lower, IDENTITY_SELECT, options, 'exact'))
    ?? (await lookupWithSelect(runtime, envKey, env, 'EntitySetName', lower, IDENTITY_SELECT, options))
    ?? (await lookupWithSelect(runtime, envKey, env, 'LogicalName', lower, IDENTITY_SELECT, options))
  if (!row?.EntitySetName) {
    throw new DvError(`无法从元数据解析 \`${input}\` 对应的实体集名。`, {
      code: 'entity-not-found',
      hint: '确认表或集合名拼写正确；也可以用 dv_metadata_read resource=entities 查看 LogicalName 与 EntitySetName。',
    })
  }
  const info = {
    logical: String(row.LogicalName ?? lower),
    set: String(row.EntitySetName),
    idName: String(row.PrimaryIdAttribute ?? `${row.LogicalName ?? lower}id`),
  }
  const ttl = runtime.inline?.entitySetTtlMs ?? undefined
  setMeta(cacheKey, info, ttl)
  setMeta(metaKey(envKey, orgOf(env), 'entity-info', info.logical.toLowerCase()), info, ttl)
  setMeta(metaKey(envKey, orgOf(env), 'entity-info', info.set.toLowerCase()), info, ttl)
  return info
}

/**
 * Resolve a table's primary key column (`accountid`, `opportunityid`, ...).
 * Cached alongside the entity set: both come from the same metadata row.
 */
export async function resolvePrimaryId(runtime, envKey, env, name, options = {}) {
  const input = assertEntityName(name)
  const lower = input.toLowerCase()
  const cacheKey = metaKey(envKey, orgOf(env), 'primary-id', lower)
  const cached = getMeta(cacheKey)
  if (cached) return cached

  const set = await resolveEntitySet(runtime, envKey, env, lower, options)
  const row = await lookupWithSelect(runtime, envKey, env, 'LogicalName', lower, IDENTITY_SELECT, options)
  const primaryId = row?.PrimaryIdAttribute
  if (!primaryId) {
    throw new DvError(`无法从元数据解析 \`${input}\` 的主键列。`, {
      code: 'entity-not-found',
      hint: '确认表名正确；也可以先用 dv_metadata_read attributes 查看 PrimaryIdAttribute。',
    })
  }
  const ttl = runtime.inline?.entitySetTtlMs ?? undefined
  setMeta(cacheKey, primaryId, ttl)
  setMeta(metaKey(envKey, orgOf(env), 'primary-id', set.toLowerCase()), primaryId, ttl)
  setMeta(metaKey(envKey, orgOf(env), 'primary-id', String(row.LogicalName ?? lower).toLowerCase()), primaryId, ttl)
  return primaryId
}
