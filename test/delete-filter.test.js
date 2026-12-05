import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { register } from '../tools/delete.js'
import { loadPlan } from '../lib/plans.js'

const env = { url: 'https://contoso-dev.crm5.dynamics.com', tenantId: 'tenant', clientId: 'client' }

function fakeRuntime(dataDir, model) {
  return {
    dataDir,
    inline: {},
    env,
    cfg: async () => ({
      defaultEnvironment: 'dev',
      environments: { dev: env },
      policy: { environments: { dev: { 'data.delete': true } } },
    }),
    findEnv: async () => ({ key: 'dev', env }),
    confirm: async () => true,
    audit: { record: async () => {} },
    gateway: {
      request: async (envKey, targetEnv, options) => {
        const logical = /LogicalName='([^']+)'/.exec(String(options.path))?.[1] ?? 'account'
        return {
          data: {
            value: [{
              LogicalName: logical,
              EntitySetName: logical === 'account' ? 'accounts' : `${logical}s`,
              PrimaryIdAttribute: 'accountid',
            }],
          },
        }
      },
      count: async () => model.total,
      getAll: async (envKey, targetEnv, set, options = {}) => {
        const limit = Math.min(options.maxRecords ?? 10, model.total)
        return {
          value: model.ids.slice(0, limit).map((id) => ({ accountid: id })),
          nextLink: null,
          truncated: limit < model.total,
          remainingInPage: 0,
          pageSize: limit,
        }
      },
      batch: async (envKey, targetEnv, operations) => {
        model.deleted.push(...operations.map((op) => op.id))
        return operations.map(() => ({ ok: true, status: 204, data: undefined }))
      },
    },
  }
}

test('plan-filter previews a sample even when the match count exceeds the sample size', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-delete-filter-'))
  const model = {
    total: 25,
    ids: Array.from({ length: 25 }, (_, index) => `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}`),
    deleted: [],
  }
  let definition
  const ctx = { tools: { register: (value) => { definition = value } } }
  await register(ctx, fakeRuntime(dataDir, model))
  try {
    const preview = await definition.execute({ action: 'plan-filter', entity: 'account', filter: 'statecode eq 0' }, {})
    assert.match(preview.text, /匹配：25 条/)
    const planId = [...preview.text.matchAll(/plan-[A-Za-z0-9-]+/g)][0][0]
    const plan = await loadPlan({ dataDir }, planId)
    assert.equal(plan.status, 'pending')
    assert.equal(plan.payload.filter, 'statecode eq 0')
    const sampleIds = preview.text.split('\n').filter((line) => /^[0-9a-f-]{36}$/.test(line))
    assert.equal(sampleIds.length, 10)

    const executed = await definition.execute({ action: 'execute', planId }, {})
    assert.match(executed.text, /成功 25/)
    assert.equal(model.deleted.length, 25)
    const finished = await loadPlan({ dataDir }, planId)
    assert.equal(finished.status, 'executed')
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
