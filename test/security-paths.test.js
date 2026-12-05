// Path-injection guards: a relationship name or a request path must never be
// able to turn one kind of write into another (or leave the service root).

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { DvError } from '../lib/errors.js'
import { assertIdentifier } from '../lib/format.js'
import { Gateway } from '../lib/gateway.js'
import { assertPlanUsable, createPlan } from '../lib/plans.js'

const env = { url: 'https://contoso-dev.crm5.dynamics.com' }
const envKey = 'demo'

function runtime(dataDir = 'unused') {
  return {
    dataDir,
    inline: {},
    async cfg() {
      return { policy: { environments: { demo: { 'data.write': true, 'data.delete': true } } } }
    },
    fetch: async () => { throw new Error('must not reach the network') },
    audit: { record: async () => {} },
    async getToken() { throw new Error('must not need a token') },
  }
}

test('relationship names cannot carry path traversal', () => {
  assert.throws(() => assertIdentifier('../contacts(abc)#', '导航属性'), (error) => error instanceof DvError && error.code === 'bad-args')
  assert.throws(() => assertIdentifier('roles#', '导航属性'), /无效的导航属性/)
  assert.equal(assertIdentifier('systemuserroles_association', '导航属性'), 'systemuserroles_association')
})

test('request paths with .., # or encoded separators are refused before the wire', async () => {
  const gateway = new Gateway(runtime())
  const bad = [
    'accounts(1)/../contacts(2)',
    'accounts(1)/../contacts(2)#',
    'accounts%2f..%2fcontacts(2)',
    'accounts(1)\\contacts(2)',
  ]
  for (const path of bad) {
    await assert.rejects(
      gateway.request(envKey, env, { method: 'DELETE', path, capability: 'data.delete' }),
      (error) => error instanceof DvError && error.code === 'bad-path',
      path,
    )
  }
})

test('a pending plan that already finished cannot be replayed, and expiresAt is bound', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-path-'))
  try {
    const plan = await createPlan({ dataDir }, {
      kind: 'write',
      envKey,
      envUrl: env.url,
      payload: { action: 'create', set: 'accounts', values: { name: 'a' } },
    })
    const file = join(dataDir, 'plans', `${plan.id}.json`)

    // Flipping a finished plan back to pending keeps the payload hash intact;
    // it must still be refused.
    await writeFile(file, JSON.stringify({ ...plan, status: 'pending', finishedAt: new Date().toISOString(), result: {} }), 'utf8')
    const revived = JSON.parse(await readFile(file, 'utf8'))
    assert.throws(() => assertPlanUsable(revived, { envKey, envUrl: env.url }), /已经使用过/)

    // Extending the lifetime also breaks the hash.
    await writeFile(file, JSON.stringify({ ...plan, expiresAt: new Date(Date.now() + 9_999_999).toISOString() }), 'utf8')
    const extended = JSON.parse(await readFile(file, 'utf8'))
    assert.throws(() => assertPlanUsable(extended, { envKey, envUrl: env.url }), /内容与创建时不一致/)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
