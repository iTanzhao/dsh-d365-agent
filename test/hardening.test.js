import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Gateway, assertLinkBelongsTo } from '../lib/gateway.js'
import { saveConfig, withConfigLock } from '../lib/config.js'
import { getToken } from '../lib/auth.js'

function response(status, body) {
  return [
    `HTTP/1.1 ${status}`,
    'Content-Type: application/json; odata.metadata=minimal',
    '',
    body ?? '',
  ].join('\r\n')
}

test('link guard accepts only the target environment data path', () => {
  const env = { url: 'https://contoso-dev.crm5.dynamics.com' }
  const good = assertLinkBelongsTo(env, 'https://contoso-dev.crm5.dynamics.com/api/data/v9.2/accounts?$skiptoken=abc')
  assert.equal(good.pathname, '/api/data/v9.2/accounts')

  assert.throws(
    () => assertLinkBelongsTo(env, 'https://contoso-dev.crm5.dynamics.com/api/other/accounts'),
    /不属于当前环境/,
  )
  assert.throws(
    () => assertLinkBelongsTo(env, 'https://contoso-dev.crm5.dynamics.com/api/data/v9.2/accounts#frag'),
    /凭据或锚点/,
  )
  assert.throws(
    () => assertLinkBelongsTo(env, 'https://elsewhere.example/api/data/v9.2/accounts'),
    /不属于当前环境/,
  )
})

test('config writes are serialized by a lockfile', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'd365-hardening-'))
  let active = 0
  let peak = 0
  await Promise.all([1, 2, 3].map(() => withConfigLock(dir, async () => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 20))
    active -= 1
  })))
  assert.equal(peak, 1)
})

test('environment keys are normalized to lowercase', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'd365-hardening-'))
  await saveConfig(dir, {
    defaultEnvironment: ' Dev ',
    environments: { Dev: { url: 'https://contoso-dev.crm5.dynamics.com' } },
    policy: { environments: { Dev: { 'data.read': true } } },
  })
  const raw = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'))
  assert.deepEqual(Object.keys(raw.environments), ['dev'])
  assert.equal(raw.defaultEnvironment, 'dev')
  assert.deepEqual(Object.keys(raw.policy.environments), ['dev'])
})

test('rotating the client secret invalidates the cached token', async () => {
  let grants = 0
  const runtime = {
    dataDir: 'test-nonexistent-dir',
    inline: {},
    tokenCache: new Map(),
    tokenInflight: new Map(),
    fetch: async () => {
      grants += 1
      return { ok: true, status: 200, json: async () => ({ access_token: `tok${grants}`, expires_in: 3600 }) }
    },
  }
  const base = { url: 'https://contoso-dev.crm5.dynamics.com', tenantId: 't', clientId: 'c' }
  const first = await getToken(runtime, 'dev', { ...base, clientSecret: 's1' })
  const cached = await getToken(runtime, 'dev', { ...base, clientSecret: 's1' })
  const rotated = await getToken(runtime, 'dev', { ...base, clientSecret: 's2' })
  assert.equal(first, cached)
  assert.equal(grants, 2)
  assert.notEqual(rotated, first)
})

test('a batch response with the wrong part count is reported unknown, not guessed', async () => {
  const runtime = {
    dataDir: 'test-nonexistent-dir',
    inline: {},
    tokenCache: new Map(),
    tokenInflight: new Map(),
    cfg: async () => ({ policy: { environments: { dev: { 'data.write': true } } } }),
    audit: { record: async () => {} },
    fetch: async (url) => {
      if (String(url).includes('oauth2')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) }
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'multipart/mixed; boundary=b1' }),
        text: async () => '--b1\r\nContent-Type: application/http\r\n\r\nHTTP/1.1 201 Created\r\n\r\n{}\r\n--b1--\r\n',
      }
    },
  }
  const gateway = new Gateway(runtime)
  const results = await gateway.batch('dev', {
    url: 'https://contoso-dev.crm5.dynamics.com',
    tenantId: 't',
    clientId: 'c',
    clientSecret: 's',
  }, [
    { method: 'POST', path: 'accounts', body: { name: 'a' } },
    { method: 'POST', path: 'accounts', body: { name: 'b' } },
  ], { chunkSize: 10 })

  assert.equal(results.length, 2)
  assert.equal(results[0].ok, false)
  assert.match(results[0].error, /不一致/)
  assert.equal(results[1].ok, false)
})
