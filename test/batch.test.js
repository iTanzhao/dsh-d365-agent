import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Gateway, parseBatchResponse } from '../lib/gateway.js'
import { getToken } from '../lib/auth.js'

const BOUNDARY = 'batchresponse_test'

function multipart(parts) {
  return parts
    .map((part) => [
      `--${BOUNDARY}`,
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      '',
      part,
      '',
    ].join('\r\n'))
    .join('') + `--${BOUNDARY}--\r\n`
}

function response(status, body) {
  return [
    `HTTP/1.1 ${status}`,
    'Content-Type: application/json; odata.metadata=minimal',
    'OData-Version: 4.0',
    '',
    body ?? '',
  ].join('\r\n')
}

test('batch responses are read per part, not as one HTTP status', () => {
  const text = multipart([
    response('204 No Content'),
    response('400 Bad Request', '{"error":{"code":"0x80040265","message":"boom"}}'),
  ])
  const results = parseBatchResponse(text, `multipart/mixed; boundary=${BOUNDARY}`)

  assert.equal(results.length, 2)
  assert.equal(results[0].status, 204)
  assert.equal(results[0].ok, true)
  assert.equal(results[1].status, 400)
  assert.equal(results[1].ok, false)
  assert.equal(results[1].data.error.message, 'boom')
})

test('a batch response without a boundary is refused', () => {
  assert.throws(() => parseBatchResponse('whatever', 'text/plain'), /缺少 multipart 边界/)
})

test('gateway.batch keeps request order and audits every operation', async () => {
  const audits = []
  const sent = []
  const runtime = {
    dataDir: 'test-nonexistent-dir',
    inline: {},
    tokenCache: new Map(),
    tokenInflight: new Map(),
    cfg: async () => ({ policy: { environments: { dev: { 'data.write': true } } } }),
    audit: { record: async (entry) => audits.push(entry) },
    fetch: async (url) => {
      if (String(url).includes('oauth2')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) }
      }
      sent.push(String(url))
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': `multipart/mixed; boundary=${BOUNDARY}` }),
        text: async () => multipart([
          response('201 Created', '{"accountid":"11111111-1111-1111-1111-111111111111"}'),
          response('400 Bad Request', '{"error":{"code":"0x80040265","message":"duplicate"}}'),
        ]),
      }
    },
  }
  const env = {
    url: 'https://contoso-dev.crm5.dynamics.com',
    tenantId: 'tenant',
    clientId: 'client',
    clientSecret: 'secret',
  }
  const gateway = new Gateway(runtime)
  const results = await gateway.batch('dev', env, [
    { method: 'POST', path: 'accounts', body: { name: 'a' }, capability: 'data.write' },
    { method: 'POST', path: 'accounts', body: { name: 'b' }, capability: 'data.write' },
  ], { tool: 'dv_write', chunkSize: 10 })

  assert.equal(sent.length, 1)
  assert.equal(results.length, 2)
  assert.equal(results[0].ok, true)
  assert.equal(results[0].data.accountid, '11111111-1111-1111-1111-111111111111')
  assert.equal(results[1].ok, false)
  assert.equal(audits.length, 2)
  assert.deepEqual(audits.map((entry) => entry.status), [201, 400])
})

test('concurrent cold-cache calls share one token grant', async () => {
  let grants = 0
  const runtime = {
    dataDir: 'test-nonexistent-dir',
    inline: {},
    tokenCache: new Map(),
    tokenInflight: new Map(),
    fetch: async () => {
      grants += 1
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) }
    },
  }
  const env = { url: 'https://contoso-dev.crm5.dynamics.com', tenantId: 't', clientId: 'c', clientSecret: 's' }

  const tokens = await Promise.all([
    getToken(runtime, 'dev', env),
    getToken(runtime, 'dev', env),
    getToken(runtime, 'dev', env),
  ])
  assert.deepEqual(tokens, ['tok', 'tok', 'tok'])
  assert.equal(grants, 1)
})
