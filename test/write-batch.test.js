import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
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
        return operations.map(() => ({ ok: true, status: 204, data: undefined }))
      },
    },
  }
}

async function withTool(fn) {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-write-batch-'))
  const calls = []
  let definition
  const ctx = { tools: { register: (value) => { definition = value } } }
  await register(ctx, fakeRuntime(dataDir, calls))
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
