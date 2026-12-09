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
  // Some sets end in "set" and are not a plural at all: `webresourceset` is the
  // entity set of the `webresource` table, so singularizing never gets there and
  // the name used to fall through to "cannot resolve".
  if (lower.endsWith('set') && lower.length > 3) out.push(lower.slice(0, -3))
  return out
}

/**
 * Table names that share a prefix or a close spelling with `input`.
 *
 * Only called on the failure path: "not found" with no alternatives is what
 * turns one typo into three tool calls, and the full list is a single response.
 * One request per environment, then cached like every other metadata answer.
 */
async function nearestEntityNames(runtime, envKey, env, input, options) {
  const cacheKey = metaKey(envKey, orgOf(env), 'entity-names', 'all')
  let names = getMeta(cacheKey)
  if (!names) {
    try {
      const response = await runtime.gateway.request(envKey, env, {
        path: 'EntityDefinitions',
        query: { $select: 'LogicalName,EntitySetName' },
        capability: 'metadata.read',
        signal: options.signal,
        tool: options.tool ?? 'entity-set',
      })
      names = (response?.data?.value ?? [])
        .flatMap((row) => [String(row.LogicalName ?? ''), String(row.EntitySetName ?? '')])
        .filter(Boolean)
      setMeta(cacheKey, names, runtime.inline?.entitySetTtlMs ?? undefined)
    } catch {
      return []
    }
  }
  const want = String(input ?? '').toLowerCase()
  const closest = names
    .map((name) => ({ name, lower: name.toLowerCase() }))
    .map((row) => ({
      ...row,
      score: row.lower.startsWith(want.slice(0, 5)) || want.startsWith(row.lower.slice(0, 5))
        ? 2
        : row.lower.includes(want.slice(0, 4)) ? 1 : 0,
    }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.lower.length - b.lower.length)
  return [...new Set(closest.slice(0, 6).map((row) => row.name))]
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
    // "The query parameter … is not supported" means this deployment refuses
    // $filter on EntityDefinitions (it redacts the parameter name, so the text
    // is the only stable signal). That is "no answer from this probe", not a
    // failure of the caller: the key form above already ran.
    const message = String(error?.message ?? '')
    if (/^Dataverse 返回 400/.test(message) && /not supported|0x80060888/i.test(message)) return undefined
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
  const info = await resolveEntityInfo(runtime, envKey, env, name, options)
  return info.set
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

  let row = await lookupWithSelect(runtime, envKey, env, 'LogicalName', lower, IDENTITY_SELECT, options, 'exact')
  // The key form is the one every deployment supports. A filter on EntitySetName
  // comes last: some deployments reject $filter on EntityDefinitions, and the
  // singular candidate is accepted only when its set name matches the input, so
  // it cannot resolve to a different table's resource.
  if (!row) {
    const candidate = await lookupWithSelect(runtime, envKey, env, 'LogicalName', lower, IDENTITY_SELECT, options)
    if (candidate && String(candidate.EntitySetName ?? '').toLowerCase() === lower) row = candidate
  }
  if (!row) row = await lookupWithSelect(runtime, envKey, env, 'EntitySetName', lower, IDENTITY_SELECT, options)
  // No guessing past this point: a singularized logical name that resolves to a
  // different table's entity set would send the next request to the wrong
  // resource. Not found is better than silently writing elsewhere.
  if (!row?.EntitySetName) {
    // Say what is actually true. The service's own words for a typo are
    // "The query parameter … is not supported", which reads like a broken API
    // and hides the only useful fact: this table does not exist.
    const close = await nearestEntityNames(runtime, envKey, env, input, options)
    throw new DvError(`没有这张表：${input}。`, {
      code: 'entity-not-found',
      hint: close.length > 0
        ? `可能是：${close.join('、')}。用 dv_metadata_read resource=entities filter="startswith(LogicalName,'…')" 查全名。`
        : '用 dv_metadata_read resource=entities filter="startswith(LogicalName,\'…\')" 按前缀查表名。',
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
  const info = await resolveEntityInfo(runtime, envKey, env, name, options)
  return info.idName
}
