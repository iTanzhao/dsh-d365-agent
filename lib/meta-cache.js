/**
 * Short-lived metadata cache.
 *
 * Every `dv_query` needs to know a table's collection name, its primary key and
 * (when the caller names columns) its column list. Those answers change only
 * when someone edits metadata, so re-reading them on every call spends a round
 * trip and a token refresh window on information the process already had.
 *
 * The cache is deliberately boring: process-local, bounded, TTL'd, and cleared
 * by the writes that invalidate it (metadata apply, environment removal). A
 * stale table name for a few minutes costs a confusing 404; an unbounded cache
 * costs memory in a long-lived host.
 */

const DEFAULT_TTL_MS = 5 * 60_000
const MAX_ENTRIES = 500

const entries = new Map()

/** Build the cache key; parts after envKey are joined so callers stay readable. */
export function metaKey(envKey, ...parts) {
  return [String(envKey), ...parts.map((part) => String(part).toLowerCase())].join('|')
}

/**
 * @returns the cached value, or undefined when missing/expired.
 */
export function getMeta(key, now = Date.now()) {
  const entry = entries.get(key)
  if (!entry) return undefined
  if (entry.expiresAt <= now) {
    entries.delete(key)
    return undefined
  }
  return entry.value
}

/** Store a value; `ttlMs` overrides the default for one entry. */
export function setMeta(key, value, ttlMs = DEFAULT_TTL_MS) {
  if (entries.size >= MAX_ENTRIES) {
    // Bounded memory: drop the oldest entry. Map preserves insertion order.
    const oldest = entries.keys().next().value
    if (oldest !== undefined) entries.delete(oldest)
  }
  entries.set(key, { value, expiresAt: Date.now() + ttlMs })
  return value
}

/**
 * Drop cached metadata. With an environment key, only that environment's
 * entries go; without, everything (tests).
 */
export function clearMetaCache(envKey) {
  if (!envKey) {
    entries.clear()
    return
  }
  const prefix = `${String(envKey)}|`
  for (const key of [...entries.keys()]) {
    if (key.startsWith(prefix)) entries.delete(key)
  }
}
