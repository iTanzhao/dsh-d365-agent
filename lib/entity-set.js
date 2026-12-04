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

/** @type {Map<string, string>} */
const cache = new Map()

/** Drop cached mappings (tests, or after metadata changes). */
export function clearEntitySetCache() {
  cache.clear()
}

function quote(value) {
  return String(value).replace(/'/g, "''")
}

async function lookup(runtime, envKey, env, field, value, options) {
  try {
    const response = await runtime.gateway.request(envKey, env, {
      path: 'EntityDefinitions',
      query: {
        $select: 'LogicalName,EntitySetName',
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
  const cacheKey = `${envKey}|${lower}`
  const cached = cache.get(cacheKey)
  if (cached) return cached

  const row = (await lookup(runtime, envKey, env, 'LogicalName', lower, options))
    ?? (await lookup(runtime, envKey, env, 'EntitySetName', lower, options))
  const set = row?.EntitySetName
  if (!set) {
    throw new DvError(`无法从元数据解析 \`${input}\` 对应的实体集名。`, {
      code: 'entity-not-found',
      hint: '确认表或集合名拼写正确；也可以用 dv_metadata_read resource=entities 查看 LogicalName 与 EntitySetName。',
    })
  }
  // Remember both spellings so `opportunity` and `opportunities` hit one entry.
  cache.set(cacheKey, set)
  cache.set(`${envKey}|${set.toLowerCase()}`, set)
  if (row.LogicalName) cache.set(`${envKey}|${String(row.LogicalName).toLowerCase()}`, set)
  return set
}
