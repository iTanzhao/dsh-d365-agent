import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { getToken, invalidateToken } from '../lib/auth.js'
import { Runtime } from '../lib/tool-runtime.js'

async function makeRuntime() {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-auth-'))
  const runtime = new Runtime({ dataDir })
  const calls = []
  runtime.fetch = async (url, init) => {
    calls.push({ url, body: String(init.body) })
    return { ok: true, status: 200, json: async () => ({ access_token: 'token-1', expires_in: 3600 }) }
  }
  return { runtime, calls }
}

const env = { url: 'https://contoso-dev.crm5.dynamics.com', cloud: 'public', tenantId: 'tenant-id', clientId: 'client-id', clientSecret: 'secret' }

test('client credentials token is requested once and cached', async () => {
  const { runtime, calls } = await makeRuntime()
  assert.equal(await getToken(runtime, 'dev', env), 'token-1')
  assert.equal(await getToken(runtime, 'dev', env), 'token-1')
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /login\.microsoftonline\.com\/tenant-id\/oauth2\/v2\.0\/token/)
  assert.match(calls[0].body, /grant_type=client_credentials/)
  assert.match(calls[0].body, /scope=https%3A%2F%2Fcontoso-dev\.crm5\.dynamics\.com%2F\.default/)
})

test('invalidating the cache forces a new token', async () => {
  const { runtime, calls } = await makeRuntime()
  await getToken(runtime, 'dev', env)
  invalidateToken(runtime, 'dev')
  await getToken(runtime, 'dev', env)
  assert.equal(calls.length, 2)
})

test('missing credentials fail with the field names', async () => {
  const { runtime } = await makeRuntime()
  await assert.rejects(() => getToken(runtime, 'dev', { ...env, clientSecret: undefined }), (error) => error.code === 'credential-missing' && /clientSecret/.test(error.message))
})
