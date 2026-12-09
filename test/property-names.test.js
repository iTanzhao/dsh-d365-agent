/**
 * Property names: a wrong column name must be one clear answer, not a loop.
 *
 * The service is case-sensitive and its 400 names only what was wrong, never
 * what exists — so these tests assert on the candidates the plugin reports, and
 * on the fact that a legitimate spelling is never rewritten behind the caller.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { assertValueColumns, explainMissingProperty, nearestNames } from '../lib/property-names.js'

const ENV_URL = 'https://contoso-build.crm5.dynamics.com'
const ENV = { url: ENV_URL }

const COLUMNS = [
  { LogicalName: 'lvo_name', SchemaName: 'lvo_Name', AttributeType: 'String' },
  { LogicalName: 'lvo_approvalprocesstemplatid', SchemaName: 'lvo_ApprovalProcessTemplateId', AttributeType: 'Lookup' },
]

/** Gateway double answering metadata reads for the columns and relationship lists. */
function metadataRuntime(columns = COLUMNS) {
  const calls = []
  return {
    calls,
    async findEnv() {
      return { key: 'build', env: ENV }
    },
    gateway: {
      async request(_key, _env, options) {
        calls.push(options)
        if (/\/Attributes$/.test(options.path)) return { data: { value: columns } }
        if (/Relationships$/.test(options.path)) return { data: { value: [] } }
        throw new Error(`unexpected path ${options.path}`)
      },
    },
  }
}

test('both spellings of a lookup column pass: logical name and schema name', async () => {
  const runtime = metadataRuntime()
  await assertValueColumns(runtime, 'build', ENV, 'lvo_approvalsteps', {
    lvo_name: 'Liang',
    'lvo_ApprovalProcessTemplateId@odata.bind': '/lvo_approvalprocesstemplates(1)',
    'lvo_approvalprocesstemplatid@odata.bind': '/lvo_approvalprocesstemplates(2)',
  })
  assert.equal(runtime.calls.length, 1, 'one metadata read, then cached')
})

test('a misspelt column is refused before the write, naming the real columns', async () => {
  const runtime = metadataRuntime()
  await assert.rejects(
    () => assertValueColumns(runtime, 'build', ENV, 'lvo_approvalsteps', { lvo_nam: 'Liang' }),
    (error) => {
      assert.equal(error.code, 'unknown-column')
      assert.match(error.message, /没有这些列：lvo_nam/)
      assert.match(String(error.hint), /lvo_name/)
      return true
    },
  )
})

test('a "Could not find a property" 400 becomes candidates for that table', async () => {
  const runtime = metadataRuntime()
  const error = new Error(
    "Dataverse 返回 400：Could not find a property named 'lvo_ApprovalProcessTemplateId' on type 'Microsoft.Dynamics.CRM.lvo_approvalstep'.",
  )
  const explained = await explainMissingProperty(runtime, error, { entity: 'lvo_approvalstep' }, {})

  assert.equal(explained.code, 'unknown-property')
  assert.match(explained.message, /lvo_approvalstep/)
  assert.match(explained.message, /lvo_ApprovalProcessTemplateId/)
  assert.match(String(explained.hint), /lvo_approvalprocesstemplatid/)
})

test('selecting a lookup by its logical name answers with the shadow column, not the same name', async () => {
  const runtime = metadataRuntime()
  const error = new Error(
    "Dataverse 返回 400：Could not find a property named 'lvo_approvalprocesstemplatid' on type 'Microsoft.Dynamics.CRM.lvo_approvalstep'.",
  )
  const explained = await explainMissingProperty(runtime, error, { entity: 'lvo_approvalstep' }, {})

  assert.equal(explained.code, 'lookup-not-selectable')
  assert.match(String(explained.hint), /_lvo_approvalprocesstemplatid_value/)
  assert.match(String(explained.hint), /relationships/)
})

test('anything that is not a missing-property 400 is passed through unchanged', async () => {
  const runtime = metadataRuntime()
  const error = new Error('Dataverse 返回 401：Unauthorized')
  assert.equal(await explainMissingProperty(runtime, error, {}, {}), error)
})

test('a collection name is resolved to its table before validating columns', async () => {
  // A separate org so the column cache from the tests above cannot answer here.
  const env = { url: 'https://contoso-build2.crm5.dynamics.com' }
  const calls = []
  const runtime = {
    async findEnv() {
      return { key: 'build', env }
    },
    gateway: {
      async request(_key, _env, options) {
        calls.push(options.path)
        if (options.path.includes("LogicalName='lvo_approvalsteps'")) {
          throw new Error('Dataverse 返回 400：The query parameter is not supported')
        }
        if (options.path.includes("LogicalName='lvo_approvalstep'") && options.path.endsWith('/Attributes')) {
          return { data: { value: COLUMNS } }
        }
        return { data: { value: [] } }
      },
    },
  }

  await assertValueColumns(runtime, 'build', env, 'lvo_approvalsteps', { lvo_name: 'Liang' })
  assert.ok(calls.some((path) => path.includes("LogicalName='lvo_approvalstep'")), 'singular form was read')

  await assert.rejects(
    () => assertValueColumns(runtime, 'build', env, 'lvo_approvalsteps', { lvo_nam: 'Liang' }),
    (error) => {
      assert.equal(error.code, 'unknown-column')
      assert.match(String(error.hint), /lvo_name/)
      return true
    },
  )
})

test('nearestNames puts the closest spelling first', () => {
  const names = ['account', 'lvo_approvalstep', 'lvo_approvalprocesstemplate', 'contact']
  assert.equal(nearestNames(names, 'lvo_approvalproc')[0], 'lvo_approvalprocesstemplate')
  assert.deepEqual(nearestNames(names, 'accunt'), ['account'])
})
