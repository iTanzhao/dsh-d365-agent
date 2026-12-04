import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearEntitySetCache, resolveEntitySet } from '../lib/entity-set.js'

function fakeRuntime(rows, calls) {
  return {
    gateway: {
      async request(envKey, env, options) {
        calls.push({ filter: options.query.$filter, capability: options.capability })
        const filter = String(options.query.$filter)
        const hit = rows.find((row) => filter.includes(row.LogicalName) || filter.includes(row.EntitySetName))
        return { data: { value: hit ? [hit] : [] } }
      },
    },
  }
}

test('entity sets come from metadata, not from adding an s', async () => {
  clearEntitySetCache()
  const calls = []
  const runtime = fakeRuntime([{ LogicalName: 'opportunity', EntitySetName: 'opportunities' }], calls)

  assert.equal(await resolveEntitySet(runtime, 'dev', {}, 'opportunity'), 'opportunities')
  // Both spellings resolve, and the second call is served from the cache.
  assert.equal(await resolveEntitySet(runtime, 'dev', {}, 'opportunities'), 'opportunities')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].capability, 'metadata.read')
})

test('an unknown name is refused with a pointer to metadata', async () => {
  clearEntitySetCache()
  const runtime = fakeRuntime([], [])
  await assert.rejects(
    () => resolveEntitySet(runtime, 'dev', {}, 'not_a_table'),
    /无法从元数据解析/,
  )
})
