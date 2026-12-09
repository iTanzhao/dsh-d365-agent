import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearEntitySetCache, resolveEntitySet } from '../lib/entity-set.js'

// Key-based addressing answers with the entity itself; the filter form answers
// with a value array. Both shapes are exercised so a regression in either path
// fails here instead of in a caller.
function fakeRuntime(rows, calls) {
  return {
    gateway: {
      async request(envKey, env, options) {
        calls.push({ path: options.path, filter: options.query?.$filter, capability: options.capability })
        const keyMatch = /^EntityDefinitions\(LogicalName='(.+)'\)$/.exec(options.path)
        if (keyMatch) {
          const logical = keyMatch[1].replace(/''/g, "'")
          const row = rows.find((item) => item.LogicalName === logical)
          return { data: row ?? {} }
        }
        const filter = String(options.query.$filter)
        const hit = rows.find((row) => filter.includes(`'${row.LogicalName}'`) || filter.includes(`'${row.EntitySetName}'`))
        return { data: { value: hit ? [hit] : [] } }
      },
    },
  }
}

test('entity sets come from metadata by logical name, not from adding an s', async () => {
  clearEntitySetCache()
  const calls = []
  const runtime = fakeRuntime([{ LogicalName: 'opportunity', EntitySetName: 'opportunities' }], calls)

  assert.equal(await resolveEntitySet(runtime, 'dev', {}, 'opportunity'), 'opportunities')
  // Both spellings resolve, and the second call is served from the cache.
  assert.equal(await resolveEntitySet(runtime, 'dev', {}, 'opportunities'), 'opportunities')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].capability, 'metadata.read')
  assert.match(calls[0].path, /^EntityDefinitions\(LogicalName=/)
})

test('a collection name resolves by singularizing it, without $filter on EntityDefinitions', async () => {
  clearEntitySetCache()
  const calls = []
  const runtime = fakeRuntime([{ LogicalName: 'savedquery', EntitySetName: 'savedqueries' }], calls)

  assert.equal(await resolveEntitySet(runtime, 'dev', {}, 'savedqueries'), 'savedqueries')
  assert.ok(calls.every((call) => call.filter === undefined), 'metadata lookup must not send $filter')
})

test('an unknown name is refused with a pointer to metadata', async () => {
  clearEntitySetCache()
  const runtime = fakeRuntime([], [])
  await assert.rejects(
    () => resolveEntitySet(runtime, 'dev', {}, 'not_a_table'),
    // The service's own wording for a typo is "query parameter not supported";
    // the error must say "no such table" and point at the prefix query instead.
    (error) => {
      assert.match(error.message, /没有这张表：not_a_table/)
      assert.match(String(error.hint), /startswith\(LogicalName/)
      return true
    },
  )
})
