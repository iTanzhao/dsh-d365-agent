import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { register } from '../tools/write.js'
import { loadPlan } from '../lib/plans.js'

const TEMPLATE_ID = '11111111-1111-1111-1111-111111111111'
const APPROVER_ID = '22222222-2222-2222-2222-222222222222'

/** Minimal runtime: metadata answers + one gateway call log. */
function fakeRuntime(dataDir, calls, options = {}) {
  const env = { url: 'https://contoso-dev.crm5.dynamics.com', tenantId: 'tenant', clientId: 'client' }
  return {
    dataDir,
    inline: {},
    cfg: async () => ({
      defaultEnvironment: 'dev',
      environments: { dev: env },
      policy: { environments: { dev: { 'data.write': true, 'security.write': true } } },
    }),
    findEnv: async () => ({ key: 'dev', env }),
    confirm: async () => options.confirm !== false,
    audit: { record: async () => {} },
    gateway: {
      request: async (envKey, targetEnv, request) => {
        calls.push({ kind: 'request', ...request })
        if (String(request.path).startsWith('EntityDefinitions')) {
          const logical = /LogicalName='([^']+)'/.exec(String(request.path))?.[1] ?? 'unknown'
          return {
            data: {
              value: [{
                LogicalName: logical,
                EntitySetName: `${logical}s`,
                PrimaryIdAttribute: `${logical}id`,
              }],
            },
          }
        }
        return { status: 204, data: undefined }
      },
      batch: async (envKey, targetEnv, operations) => {
        calls.push({ kind: 'batch', operations })
        return operations.map((operation, index) => {
          const created = options.createdIds?.[index]
          return created
            ? { ok: true, status: 201, data: { [options.primaryId ?? 'new_steptemplateid']: created } }
            : { ok: true, status: 204, data: undefined }
        })
      },
    },
  }
}

async function withTool(fn, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-write-batch-'))
  const calls = []
  let definition
  const ctx = { tools: { register: (value) => { definition = value } } }
  await register(ctx, fakeRuntime(dataDir, calls, options))
  try {
    await fn({ dataDir, calls, execute: (args) => definition.execute(args, {}) })
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
}

test('plan-batch carries record writes and relationship links in one plan', async () => {
  await withTool(async ({ dataDir, calls, execute }) => {
    const planned = await execute({
      action: 'plan-batch',
      entity: 'new_steptemplate',
      records: [{ id: TEMPLATE_ID, values: { new_name: 'renamed' } }],
      links: [
        {
          action: 'associate',
          id: TEMPLATE_ID,
          relationship: 'new_steptemplate_approver',
          targetEntity: 'new_approver',
          targetId: APPROVER_ID,
        },
      ],
    })
    assert.match(planned.text, /记录：新建 0 条，更新 1 条/)
    assert.match(planned.text, /关系：建立 1 条，解除 0 条/)

    const planId = /计划 (\S+)：/.exec(planned.text)[1]
    const plan = await loadPlan({ dataDir }, planId)
    assert.equal(plan.status, 'pending')
    assert.equal(plan.payload.records.length, 1)
    assert.equal(plan.payload.links.length, 1)
    assert.equal(plan.payload.links[0].action, 'associate')

    assert.equal(calls.filter((call) => call.kind === 'batch').length, 0)
  })
})

test('execute performs record writes and $ref association after one confirmation', async () => {
  await withTool(async ({ dataDir, calls, execute }) => {
    const planned = await execute({
      action: 'plan-batch',
      entity: 'new_steptemplate',
      records: [{ id: TEMPLATE_ID, values: { new_name: 'renamed' } }],
      links: [
        {
          action: 'associate',
          id: TEMPLATE_ID,
          relationship: 'new_steptemplate_approver',
          targetEntity: 'new_approver',
          targetId: APPROVER_ID,
        },
        {
          action: 'disassociate',
          id: TEMPLATE_ID,
          relationship: 'new_steptemplate_approver',
          targetEntity: 'new_approver',
          targetId: '00000000-0000-0000-0000-000000000001',
        },
      ],
    })
    const planId = /计划 (\S+)：/.exec(planned.text)[1]

    const result = await execute({ action: 'execute', entity: 'new_steptemplate', planId })
    assert.match(result.text, /成功 3，失败 0/)

    const methods = calls
      .filter((call) => call.kind === 'request' && !String(call.path).startsWith('EntityDefinitions'))
      .map((call) => `${call.method} ${call.path}${call.query?.$id ? ` $id=${call.query.$id}` : ''}`)
    assert.deepEqual(methods, [
      `POST new_steptemplates(${TEMPLATE_ID})/new_steptemplate_approver/$ref`,
      `DELETE new_steptemplates(${TEMPLATE_ID})/new_steptemplate_approver/$ref $id=https://contoso-dev.crm5.dynamics.com/api/data/v9.2/new_approvers(00000000-0000-0000-0000-000000000001)`,
    ])
    assert.equal(
      calls.find((call) => call.kind === 'request' && call.method === 'POST' && !String(call.path).startsWith('EntityDefinitions')).body['@odata.id'],
      `https://contoso-dev.crm5.dynamics.com/api/data/v9.2/new_approvers(${APPROVER_ID})`,
    )

    const plan = await loadPlan(fakeRuntime(dataDir, calls), planId)
    assert.equal(plan.status, 'executed')
  })
})

test('plan-batch refuses a link without an action', async () => {
  await withTool(async ({ execute }) => {
    await assert.rejects(
      execute({
        action: 'plan-batch',
        entity: 'new_steptemplate',
        links: [{ id: TEMPLATE_ID, relationship: 'likes', targetEntity: 'new_approver', targetId: APPROVER_ID }],
      }),
      /action 必须是 associate 或 disassociate/,
    )
  })
})

test('plan-batch executeNow creates the plan and writes after one confirmation', async () => {
  const created = '33333333-3333-3333-3333-333333333333'
  await withTool(async ({ dataDir, calls, execute }) => {
    const result = await execute({
      action: 'plan-batch',
      entity: 'new_steptemplate',
      executeNow: true,
      records: [{ values: { new_name: 'Liang Jing' } }],
    })

    assert.match(result.text, /批量执行完成：成功 1，失败 0/)
    assert.match(result.text, new RegExp(`1\\. ${created} — Liang Jing`))

    // One card, one batch: the plan was created and executed inside this call.
    assert.equal(calls.filter((call) => call.kind === 'batch').length, 1)
    const plans = await readdir(join(dataDir, 'plans'))
    assert.equal(plans.length, 1)
    const plan = await loadPlan(fakeRuntime(dataDir, calls), plans[0].replace(/\.json$/, ''))
    assert.equal(plan.status, 'executed')
    assert.equal(plan.payload.records.length, 1)
  }, { createdIds: [created] })
})

test('plan-batch executeNow leaves the plan pending when the card is declined', async () => {
  await withTool(async ({ dataDir, calls, execute }) => {
    const result = await execute({
      action: 'plan-batch',
      entity: 'new_steptemplate',
      executeNow: true,
      records: [{ values: { new_name: 'declined' } }],
    })

    assert.match(result.text, /已取消执行/)
    assert.equal(calls.filter((call) => call.kind === 'batch').length, 0)
    const plans = await readdir(join(dataDir, 'plans'))
    const plan = await loadPlan(fakeRuntime(dataDir, calls), plans[0].replace(/\.json$/, ''))
    assert.equal(plan.status, 'pending')
  }, { confirm: false })
})

test('execute renews a plan that is about to expire instead of failing', async () => {
  await withTool(async ({ dataDir, calls, execute }) => {
    const planned = await execute({
      action: 'plan-batch',
      entity: 'new_steptemplate',
      records: [{ id: TEMPLATE_ID, values: { new_name: 'renamed' } }],
    })
    const planId = /计划 (\S+)：/.exec(planned.text)[1]

    // Rewrite the plan as if it had been created 9m59s ago: same payload, new
    // expiry, hash recomputed over it (the hash covers expiresAt).
    const { planHash } = await import('../lib/plans.js')
    const { readJson, writeJsonAtomic } = await import('../lib/config.js')
    const file = join(dataDir, 'plans', `${planId}.json`)
    const original = await readJson(file)
    const expiresAt = new Date(Date.now() + 2_000).toISOString()
    await writeJsonAtomic(file, {
      ...original,
      expiresAt,
      hash: planHash({
        kind: original.kind,
        envKey: original.env,
        envUrl: original.envUrl,
        expiresAt,
        payload: original.payload,
      }),
    })

    const result = await execute({ action: 'execute', entity: 'new_steptemplate', planId })
    assert.match(result.text, /成功 1，失败 0/)

    const plan = await loadPlan(fakeRuntime(dataDir, calls), planId)
    assert.equal(plan.status, 'executed')
    assert.ok(Date.parse(plan.expiresAt) > Date.now() + 5 * 60 * 1000)
  })
})
