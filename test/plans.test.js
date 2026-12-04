// Plan lifecycle: one-shot claims, tamper detection, and the two ways a person
// closes a plan (cancel vs. mark as checked by hand).

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  assertPlanUsable, claimPlan, createPlan, finishPlan, listPlans, loadPlan, resolvePlan,
} from '../lib/plans.js'
import { capabilityForRelationship, capabilityForWritePath } from '../lib/relationships.js'
import { assertLinkBelongsTo } from '../lib/gateway.js'

const env = { envKey: 'demo', envUrl: 'https://contoso-dev.crm5.dynamics.com' }

async function makeRuntime() {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-plans-'))
  return { dataDir }
}

test('plan round-trip keeps kind, env, hash and pending status', async () => {
  const runtime = await makeRuntime()
  try {
    const plan = await createPlan(runtime, {
      kind: 'batch-write',
      ...env,
      payload: { set: 'accounts', records: [{ index: 0, values: { name: 'a' } }] },
    })
    assert.equal(plan.status, 'pending')
    assert.match(plan.hash, /^[0-9a-f]{64}$/)
    const loaded = await loadPlan(runtime, plan.id)
    assert.equal(loaded.env, 'demo')
    assert.equal(loaded.payload.set, 'accounts')
    assert.doesNotThrow(() => assertPlanUsable(loaded, env))
    assert.equal((await listPlans(runtime, { status: 'pending' })).length, 1)
  } finally {
    await rm(runtime.dataDir, { recursive: true, force: true })
  }
})

test('editing a plan on disk is refused before execution', async () => {
  const runtime = await makeRuntime()
  try {
    const plan = await createPlan(runtime, {
      kind: 'batch-write',
      ...env,
      payload: { set: 'accounts', records: [{ index: 0, values: { name: 'a' } }] },
    })
    const file = join(runtime.dataDir, 'plans', `${plan.id}.json`)
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.payload.records[0].values.name = 'tampered'
    await writeFile(file, JSON.stringify(raw))
    const loaded = await loadPlan(runtime, plan.id)
    assert.throws(() => assertPlanUsable(loaded, env), (error) => error.code === 'plan-invalid')
    await assert.rejects(() => claimPlan(runtime, plan.id, env), (error) => error.code === 'plan-invalid')
  } finally {
    await rm(runtime.dataDir, { recursive: true, force: true })
  }
})

test('a plan can be claimed exactly once', async () => {
  const runtime = await makeRuntime()
  try {
    const plan = await createPlan(runtime, { kind: 'batch-write', ...env, payload: { set: 'accounts', records: [] } })
    const claimed = await claimPlan(runtime, plan.id, env)
    assert.equal(claimed.status, 'executing')
    assert.ok(claimed.executionId)
    await assert.rejects(() => claimPlan(runtime, plan.id, env), (error) => error.code === 'plan-invalid')
    await finishPlan(runtime, claimed, 'executed', { outcomes: [{ index: 0, status: 'ok' }] })
    assert.equal((await loadPlan(runtime, plan.id)).status, 'executed')
    await assert.rejects(() => claimPlan(runtime, plan.id, env), (error) => error.code === 'plan-invalid')
  } finally {
    await rm(runtime.dataDir, { recursive: true, force: true })
  }
})

test('an interrupted plan cannot run again but can be marked checked', async () => {
  const runtime = await makeRuntime()
  try {
    const plan = await createPlan(runtime, { kind: 'batch-write', ...env, payload: { set: 'accounts', records: [] } })
    const claimed = await claimPlan(runtime, plan.id, env)
    // Simulate a crash mid-run: the file keeps status "executing".
    await finishPlan(runtime, claimed, 'unknown', { error: 'socket hang up' })
    const before = await loadPlan(runtime, plan.id)
    assert.equal(before.status, 'unknown')
    assert.throws(() => assertPlanUsable(before, env), (error) => error.code === 'plan-invalid')
    const resolved = await resolvePlan(runtime, plan.id, '已手工核对：0 条写入')
    assert.equal(resolved.status, 'resolved')
    await assert.rejects(() => claimPlan(runtime, plan.id, env), (error) => error.code === 'plan-invalid')
  } finally {
    await rm(runtime.dataDir, { recursive: true, force: true })
  }
})

test('a pending plan must be cancelled, not marked checked', async () => {
  const runtime = await makeRuntime()
  try {
    const plan = await createPlan(runtime, { kind: 'batch-write', ...env, payload: { set: 'accounts', records: [] } })
    await assert.rejects(() => resolvePlan(runtime, plan.id, ''), (error) => error.code === 'plan-invalid')
  } finally {
    await rm(runtime.dataDir, { recursive: true, force: true })
  }
})

test('expired plans are refused with a regenerating hint', async () => {
  const runtime = await makeRuntime()
  try {
    const plan = await createPlan(runtime, { kind: 'batch-write', ...env, payload: { set: 'accounts', records: [] } })
    const file = join(runtime.dataDir, 'plans', `${plan.id}.json`)
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.expiresAt = new Date(Date.now() - 60_000).toISOString()
    await writeFile(file, JSON.stringify(raw))
    const loaded = await loadPlan(runtime, plan.id)
    assert.throws(() => assertPlanUsable(loaded, env), (error) => error.code === 'plan-invalid')
  } finally {
    await rm(runtime.dataDir, { recursive: true, force: true })
  }
})

test('relationships and link guards route security administration to security.write', () => {
  for (const name of ['systemuserroles_association', 'teamroles_association', 'systemuserprofiles_association', 'teamprofiles_association', 'teammembership_association']) {
    assert.equal(capabilityForRelationship(name), 'security.write')
  }
  assert.equal(capabilityForRelationship('contacts') ?? null, null)
  assert.equal(capabilityForWritePath('/accounts(1)/systemuserroles_association/$ref', 'POST'), 'security.write')
  assert.equal(capabilityForWritePath('/accounts(1)/contacts/$ref', 'POST') ?? null, null)
  assert.equal(capabilityForWritePath('/accounts(1)/systemuserroles_association/$ref', 'GET') ?? null, null)

  const target = { envKey: 'demo', cloud: 'public', url: 'https://contoso-dev.crm5.dynamics.com' }
  assert.doesNotThrow(() => assertLinkBelongsTo(target, 'https://contoso-dev.crm5.dynamics.com/api/data/v9.2/accounts?$skiptoken=abc'))
  assert.throws(() => assertLinkBelongsTo(target, 'https://evil.example/api/data/v9.2/accounts?$skiptoken=abc'))
  assert.throws(() => assertLinkBelongsTo(target, 'https://contoso-dev.crm5.dynamics.com/oauth/authorize?x=1'))
  assert.throws(() => assertLinkBelongsTo(target, 'not a url'))
})
