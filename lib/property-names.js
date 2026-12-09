/**
 * Property names: casing, candidates and the "guess → 400 → guess again" loop.
 *
 * The service is case-sensitive on property names (`lvo_ApprovalProcessTemplateId`
 * is not `lvo_approvalprocesstemplatid`), and its 400 says only which name was
 * wrong — never which name exists. That turns a typo into a retry loop: the
 * caller guesses, the service refuses, the caller guesses differently.
 *
 * This module answers with the real names. Metadata is read once per table and
 * cached, so a corrected call costs nothing after the first lookup, and a wrong
 * name fails before the request leaves the plugin, with the candidates attached.
 */
import { DvError } from './errors.js'

const TTL_MS = 5 * 60 * 1000

/** AttributeType values whose column cannot be selected by its logical name. */
const LOOKUP_TYPES = new Set(['lookup', 'owner', 'customer'])

/** `${org}::${entity}` → `{ at, columns }` / `{ at, navs }`. */
const columns = new Map()
const navs = new Map()

function orgOf(env) {
  return String(env?.url ?? '').trim().toLowerCase()
}

function cacheKey(env, entity, kind) {
  return `${kind}::${orgOf(env)}::${String(entity ?? '').toLowerCase()}`
}

function isMissingTable(error) {
  return /^Dataverse 返回 (400|404)/.test(String(error?.message ?? ''))
}

/** `lvo_approvalsteps` → [`lvo_approvalsteps`, `lvo_approvalstep`, `lvo_approval`] (same rule as entity-set). */
function candidatesFor(entity) {
  const lower = String(entity ?? '').trim().toLowerCase()
  if (!lower) return []
  const list = [lower]
  if (lower.endsWith('s')) list.push(lower.slice(0, -1))
  if (lower.endsWith('set') && lower.length > 3) list.push(lower.slice(0, -3))
  return [...new Set(list)]
}

/**
 * Ask one metadata path, trying the input as given and then its singular form.
 * A collection name (`lvo_approvalsteps`) is a legitimate `entity=` argument to a
 * write tool, so the index must not fall back to "no metadata" for it.
 * @returns `{ candidate, response }` for the name that answered, else undefined.
 */
async function requestMetadata(runtime, envKey, env, entity, suffix, query, options) {
  for (const candidate of candidatesFor(entity)) {
    try {
      const response = await runtime.gateway.request(envKey, env, {
        path: `EntityDefinitions(LogicalName='${candidate.replace(/'/g, "''")}')${suffix}`,
        query,
        capability: 'metadata.read',
        signal: options.signal,
        tool: options.tool ?? 'dv_write',
      })
      return { candidate, response }
    } catch (error) {
      if (!isMissingTable(error)) throw error
    }
  }
  return undefined
}

/**
 * Columns of one table: `[{ logical, schema, type }]`, cached for five minutes.
 * A caller that passed a name that is not a table gets `[]` (no correction, no failure).
 * @param runtime - the tool runtime.
 * @param envKey - environment key.
 * @param env - environment descriptor.
 * @param entity - logical name (`account`) or set name (`accounts`).
 * @param options - `{ signal, tool }`.
 */
export async function attributeIndex(runtime, envKey, env, entity, options = {}) {
  const key = cacheKey(env, entity, 'columns')
  const hit = columns.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.list
  const answered = await requestMetadata(runtime, envKey, env, entity, '/Attributes', {
    $select: 'LogicalName,SchemaName,AttributeType',
  }, options)
  if (!answered) return []
  const list = (answered?.response?.data?.value ?? [])
    .map((row) => ({
      logical: String(row.LogicalName ?? ''),
      schema: String(row.SchemaName ?? ''),
      type: String(row.AttributeType ?? ''),
    }))
    // A column row always carries a schema name; anything else (a table row, a
    // stub that answered something else) is not a column list and must not turn
    // into a correction.
    .filter((row) => row.logical !== '' && (row.schema !== '' || row.type !== ''))
  columns.set(key, { at: Date.now(), list })
  columns.set(cacheKey(env, answered.candidate, 'columns'), { at: Date.now(), list })
  return list
}

/** Navigation property names of one table (lookups and N:N), cached like columns. */
export async function navigationIndex(runtime, envKey, env, entity, options = {}) {
  const key = cacheKey(env, entity, 'navs')
  const hit = navs.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.list
  const list = []
  let resolved
  for (const [collection, select] of [
    ['ManyToOneRelationships', 'SchemaName,ReferencingEntityNavigationPropertyName'],
    ['ManyToManyRelationships', 'SchemaName'],
  ]) {
    const answered = await requestMetadata(runtime, envKey, env, entity, `/${collection}`, { $select: select }, options)
    if (!answered) continue
    resolved = answered.candidate
    for (const row of answered.response?.data?.value ?? []) {
      if (row.ReferencingEntityNavigationPropertyName) list.push(String(row.ReferencingEntityNavigationPropertyName))
      if (row.SchemaName) list.push(String(row.SchemaName))
    }
  }
  navs.set(key, { at: Date.now(), list })
  if (resolved) navs.set(cacheKey(env, resolved, 'navs'), { at: Date.now(), list })
  return list
}

/** The column a caller meant, matched on logical or schema name without case. */
export function matchColumn(list, name) {
  const want = String(name ?? '').toLowerCase()
  if (!want) return undefined
  return list.find((row) => row.logical.toLowerCase() === want || row.schema.toLowerCase() === want)
}

/** Edit distance, capped: only "is this a typo of that" matters here. */
function distance(a, b, cap = 3) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const current = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + cost)
      diagonal = previous[j]
      previous[j] = current
    }
  }
  return previous[b.length]
}

/** Up to `limit` names that share a prefix, contain each other, or are a typo away. */
export function nearestNames(names, name, limit = 6) {
  const want = String(name ?? '').toLowerCase()
  const unique = [...new Set(names.filter(Boolean))]
  const scored = unique
    .map((candidate) => {
      const lower = candidate.toLowerCase()
      let common = 0
      while (common < lower.length && common < want.length && lower[common] === want[common]) common += 1
      let score = 0
      if (lower.startsWith(want) || want.startsWith(lower)) score = 3
      else if (lower.includes(want) || want.includes(lower)) score = 2
      else if (common >= 8) score = 1
      else if (distance(lower, want) <= 2) score = 0.5
      return { candidate, score, length: Math.abs(lower.length - want.length) }
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.length - b.length)
  return scored.slice(0, limit).map((row) => row.candidate)
}

function candidatesText(list, limit = 6) {
  // Empty means "no similar name in the metadata this call did read", not
  // "metadata unavailable": claiming the latter sends people to re-read a table
  // the tool just read.
  return list.length === 0
    ? '（元数据里没有相近的列名，用 dv_metadata_read resource=attributes 看全部列）'
    : list.slice(0, limit).join('、')
}

/**
 * Refuse a value key that no column of the table has, before the write is sent.
 *
 * The service answers such a key with "Could not find a property named 'X'",
 * which never says what the real name is; this checks against metadata and
 * throws with the candidates instead, so a typo costs one call, not a loop.
 * A key that only differs by case is left exactly as the caller wrote it: both
 * spellings can be legitimate (logical name vs schema name), and silently
 * rewriting one into the other is how a working write starts failing.
 */
export async function assertValueColumns(runtime, envKey, env, entity, values, options = {}) {
  const list = await attributeIndex(runtime, envKey, env, entity, options)
  if (list.length === 0) return
  const unknown = []
  for (const key of Object.keys(values ?? {})) {
    const bind = key.endsWith('@odata.bind')
    const prop = bind ? key.slice(0, -'@odata.bind'.length) : key
    // `@odata.type`-style annotations, shadow columns (`_x_value`) and nested
    // paths are not column keys this check owns.
    if (!prop || prop.startsWith('_') || prop.includes('/') || prop.includes('@')) continue
    if (!matchColumn(list, prop)) unknown.push(prop)
  }
  if (unknown.length === 0) return
  const suggestions = unknown.flatMap((name) => nearestNames(list.flatMap((row) => [row.logical, row.schema]), name))
  throw new DvError(`表 ${entity} 没有这些列：${unknown.join('、')}`, {
    code: 'unknown-column',
    hint: `按元数据应为：${candidatesText([...new Set(suggestions)])}。列名区分大小写，写之前先用 dv_metadata_read resource=attributes 核对。`,
  })
}

/**
 * Turn a "Could not find a property named 'X' on type 'Y'" 400 into an error that
 * names the candidates. Anything else is returned unchanged.
 */
export async function explainMissingProperty(runtime, error, args = {}, exec = {}) {
  const match = /Could not find a property named '([^']+)' on type 'Microsoft\.Dynamics\.CRM\.([A-Za-z0-9_]+)'/.exec(String(error?.message ?? ''))
  if (!match) return error
  const [, property, entity] = match
  try {
    const { key, env } = await runtime.findEnv(args)
    const columnsOfTable = await attributeIndex(runtime, key, env, entity, { signal: exec?.signal, tool: 'dv_query' })
    // A lookup column is never selectable by its logical name: the value lives in
    // the `_<name>_value` shadow column and the navigation property has its own
    // spelling. Saying "可能是 <the same name>" there is the loop this fix is for.
    const lookup = columnsOfTable.find(
      (row) => row.logical.toLowerCase() === property.toLowerCase()
        && LOOKUP_TYPES.has(row.type.toLowerCase()),
    )
    if (lookup) {
      return new DvError(`表 ${entity} 的属性 ${property} 是 lookup（服务端区分大小写）`, {
        code: 'lookup-not-selectable',
        hint: `$select 用 _${lookup.logical}_value；$expand 用导航属性名（大小写可能不同，先 dv_metadata_read resource=relationships entity=${entity}）。`,
      })
    }
    const navNames = await navigationIndex(runtime, key, env, entity, { signal: exec?.signal })
    const names = [...columnsOfTable.flatMap((row) => [row.logical, row.schema]), ...navNames]
    return new DvError(`表 ${entity} 没有属性 ${property}（服务端区分大小写）`, {
      code: 'unknown-property',
      hint: `可能是：${candidatesText(nearestNames(names, property))}。查全部列用 dv_metadata_read resource=attributes entity=${entity}。`,
    })
  } catch {
    return error
  }
}

/** Wrap a tool definition so property-name 400s come back with candidates. */
export function withPropertyHints(definition, runtime) {
  const inner = definition.execute
  return {
    ...definition,
    async execute(args, exec) {
      try {
        return await inner.call(definition, args, exec)
      } catch (error) {
        throw await explainMissingProperty(runtime, error, args, exec)
      }
    },
  }
}
