import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Gateway } from '../lib/gateway.js'

const env = { url: 'https://contoso-dev.crm5.dynamics.com', tenantId: 'tenant', clientId: 'client' }

function batchRuntime() {
  const sent = []
  return {
    sent,
    inline: {},
    dataDir: 'C:/tmp',
    cfg: async () => ({
      defaultEnvironment: 'dev',
      environments: { dev: env },
      policy: { environments: { dev: { 'data.write': true, 'data.delete': true, 'security.write': true } } },
    }),
    audit: { record: async () => {} },
  }
}

/**
 * A batch response that does not carry the same number of sub-responses as it
 * sent cannot be mapped by position. Two rows failing for one reason must not
 * be reported as one row failing and one row succeeding.
 */
test('a short batch response marks every row in that chunk unknown', async () => {
  const runtime = batchRuntime()
  const gateway = new Gateway(runtime)
  let calls = 0
  // Pretend the server answered with a single part for a two-request chunk.
  gateway.sendBatchChunk = async () => {
    calls++
    return [{ ok: true, status: 204, data: undefined }]
  }
  const results = await gateway.batch('dev', env, [
    { method: 'DELETE', path: 'accounts(1)', capability: 'data.delete' },
    { method: 'DELETE', path: 'accounts(2)', capability: 'data.delete' },
  ], { capability: 'data.delete', chunkSize: 2, onError: 'continue' })

  assert.equal(calls, 1)
  assert.equal(results.length, 2)
  for (const result of results) {
    assert.equal(result.ok, false)
    assert.equal(result.unknown, true)
    assert.match(result.error, /不可信/)
  }
})

test('abort stops after a chunk whose response cannot be mapped', async () => {
  const runtime = batchRuntime()
  const gateway = new Gateway(runtime)
  let calls = 0
  gateway.sendBatchChunk = async () => {
    calls++
    return []
  }
  const operations = Array.from({ length: 4 }, (_, index) => ({
    method: 'DELETE',
    path: `accounts(${index + 1})`,
    capability: 'data.delete',
  }))
  const results = await gateway.batch('dev', env, operations, { capability: 'data.delete', chunkSize: 2, onError: 'abort' })

  // The first broken chunk is reported; abort must prevent the second chunk.
  assert.equal(calls, 1)
  // The whole batch is still returned so callers can report per-row outcomes:
  // the two dispatched rows are `unknown`, the two never-sent rows `skipped`.
  assert.equal(results.length, 4)
  assert.ok(results.slice(0, 2).every((result) => result.unknown === true))
  assert.ok(results.slice(2).every((result) => result.skipped === true))
})

