/**
 * Chunking policy for `$batch` writes.
 *
 * The chunk size trades request count against the blast radius of one failed
 * chunk: smaller chunks re-send less on retry, larger chunks finish faster.
 * It is resolved inline → config → environment → default so an operator can
 * tune it per install or per environment WITHOUT editing tool code.
 */
export const DEFAULT_CHUNK_SIZE = 50
export const MAX_CHUNK_SIZE = 1000

/**
 * Resolve the effective chunk size.
 * @param options - `{ inline, config, env }` where each may carry
 *   `batchChunkSize`.
 * @returns positive integer within [1, 1000].
 */
export function resolveChunkSize({ inline = {}, config = {}, env = {} } = {}) {
  const candidates = [inline.batchChunkSize, config.batchChunkSize, env.batchChunkSize]
  for (const raw of candidates) {
    const value = Number(raw)
    if (Number.isInteger(value) && value > 0) {
      return Math.min(Math.max(value, 1), MAX_CHUNK_SIZE)
    }
  }
  return DEFAULT_CHUNK_SIZE
}

/**
 * Split a list into chunks; the last chunk may be short.
 * @param items - array to split.
 * @param size - chunk size.
 */
export function chunkOf(items, size) {
  const out = []
  for (let index = 0; index < items.length; index += size) {
    out.push(items.slice(index, index + size))
  }
  return out
}
