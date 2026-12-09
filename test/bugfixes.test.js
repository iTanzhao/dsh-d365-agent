/**
 * Regression tests for the six issues in d365-agent-plugin-bugs.md.
 *
 * Every case is written against the request the tool actually builds: the bugs
 * were all "the call was wrong before it left the plugin", so asserting on the
 * captured $select / $filter / path is the honest test, not a mocked success.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { clearEntitySetCache, resolveEntitySet } from '../lib/entity-set.js'
import { register as registerMetadataRead } from '../tools/metadata-read.js'
import { register as registerQuery } from '../tools/query.js'
import { register as registerSolution } from '../tools/solution.js'
import { register as registerWorkflow } from '../tools/workflow.js'

const ENV_URL = 'https://contoso-build.crm5.dynamics.com'
const ENV = { url: ENV_URL }

/** Gateway double: route on `{ path, query }`, record every call, return the answer. */
function harness(router) {
  const calls = []
  const record = async (options) => {
    calls.push({ path: options.path, query: options.query, method: options.method ?? 'GET' })
    const answer = await router(options, calls)
    if (answer instanceof Error) throw answer
    return answer
  }
  const runtime = {
    config: {},
    async findEnv() { return { key: 'build', env: ENV } },
    async cfg() { return { policy: {} } },
    async confirm() { return false },
    audit: { async record() {} },
    gateway: {
      request: async (_key, _env, options) => record(options),
      async getAll(_key, _env, path, options) {
        const answer = await record({ path, query: options.query })
        return { value: answer?.data?.value ?? [], truncated: false, nextLink: undefined }
      },
      async getPage() { throw new Error('getPage is not used by these tests') },
    },
  }
  return { runtime, calls }
}

async function tool(register, runtime) {
  let definition
  await register({ tools: { register(value) { definition = value } } }, runtime)
  return definition
}

test('custom_apis is organization-level: no entity required, and the step property is the real column', async () => {
  const { runtime, calls } = harness(({ path }) => {
    if (path === 'customapis') {
      return { data: { value: [{ uniquename: 'contoso_Approve', allowedcustomprocessingsteptype: 2 }] } }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  const result = await definition.execute({ resource: 'custom_apis' }, {})

  assert.match(result.text, /1 个自定义 API/)
  assert.equal(calls[0].path, 'customapis')
  assert.match(String(calls[0].query.$select), /allowedcustomprocessingsteptype/)
  assert.doesNotMatch(String(calls[0].query.$select), /(^|,)allowedsteptype(,|$)/)
})

test('sitemaps also works without an entity, since it is a fixed collection', async () => {
  const { runtime, calls } = harness(({ path }) => {
    if (path === 'msdyn_sitemaps') return { data: { value: [{ msdyn_name: 'Main' }] } }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  const result = await definition.execute({ resource: 'sitemaps' }, {})

  assert.match(result.text, /1 个站点地图/)
  assert.equal(calls[0].path, 'msdyn_sitemaps')
})

test('dv_workflow show selects the trigger columns instead of throwing SHOW_SELECT', async () => {
  const id = 'fd45540c-e7d5-4895-9237-b97d795d38c0'
  const { runtime, calls } = harness(({ path }) => {
    if (path === `workflows(${id})`) {
      return {
        data: {
          workflowid: id,
          name: 'AR Dispute Approval',
          category: 0,
          type: 1,
          statecode: 0,
          primaryentity: 'lvo_ardisputerequest',
          mode: 0,
          scope: 4,
          ondemand: true,
        },
      }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerWorkflow, runtime)

  const result = await definition.execute({ action: 'show', id }, {})

  assert.doesNotMatch(result.text, /SHOW_SELECT/)
  assert.match(result.text, /AR Dispute Approval/)
  const select = String(calls[0].query.$select)
  for (const column of ['triggeroncreate', 'triggeronupdateattributelist', 'triggerondelete', 'scope', 'ondemand']) {
    assert.match(select, new RegExp(column), `show must select ${column}`)
  }
})

test('a set name that ends in "set" resolves to the table behind it', async () => {
  clearEntitySetCache()
  const rows = [{ LogicalName: 'webresource', EntitySetName: 'webresourceset' }]
  const { runtime } = harness(({ path }) => {
    const byKey = /^EntityDefinitions\(LogicalName='(.+)'\)$/.exec(path)
    if (byKey) return { data: rows.find((row) => row.LogicalName === byKey[1]) ?? {} }
    if (path === 'EntityDefinitions') return { data: { value: [] } }
    throw new Error(`unexpected path ${path}`)
  })

  assert.equal(await resolveEntitySet(runtime, 'build', ENV, 'webresourceset'), 'webresourceset')
})

test('a deployment that rejects $filter on EntityDefinitions reports "not found", not a raw 400', async () => {
  clearEntitySetCache()
  const { runtime } = harness(({ path, query }) => {
    if (path === 'EntityDefinitions' && query?.$filter) {
      return new Error('Dataverse 返回 400：The query parameter [REDACTED] is not supported.')
    }
    if (/^EntityDefinitions\(LogicalName=/.test(path)) return { data: {} }
    throw new Error(`unexpected path ${path}`)
  })

  await assert.rejects(
    () => resolveEntitySet(runtime, 'build', ENV, 'mysterytable'),
    /没有这张表：mysterytable/,
  )
})

test('dv_query accepts _x_value for a lookup column and still refuses it for a plain column', async () => {
  const attributes = [
    { LogicalName: 'name', AttributeType: 'String' },
    { LogicalName: 'plugintypeid', AttributeType: 'Lookup' },
  ]
  const { runtime, calls } = harness(({ path }) => {
    if (path === "EntityDefinitions(LogicalName='sdkmessageprocessingstep')") {
      return {
        data: {
          LogicalName: 'sdkmessageprocessingstep',
          EntitySetName: 'sdkmessageprocessingsteps',
          PrimaryIdAttribute: 'sdkmessageprocessingstepid',
        },
      }
    }
    if (path === "EntityDefinitions(LogicalName='sdkmessageprocessingstep')/Attributes") {
      return { data: { value: attributes } }
    }
    if (path === 'sdkmessageprocessingsteps') {
      return { data: { value: [{ name: 'Step 1', _plugintypeid_value: 'plugintype-guid' }] } }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerQuery, runtime)

  await definition.execute(
    { action: 'query', entity: 'sdkmessageprocessingstep', select: 'name,_plugintypeid_value', top: 1 },
    {},
  )
  const dataCall = calls.find((call) => call.path === 'sdkmessageprocessingsteps')
  assert.match(String(dataCall.query.$select), /_plugintypeid_value/)

  await assert.rejects(
    () => definition.execute(
      { action: 'query', entity: 'sdkmessageprocessingstep', select: 'name,_name_value', top: 1 },
      {},
    ),
    /没有这些列/,
  )
})

test('option_sets casts on the collection so the payload actually carries the options', async () => {
  const path = "EntityDefinitions(LogicalName='account')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata"
  const { runtime, calls } = harness((response) => {
    if (response.path === path) {
      return {
        data: {
          value: [{
            LogicalName: 'accountcategorycode',
            OptionSet: {
              Options: [{
                Value: 1,
                Label: {
                  LocalizedLabels: [{ LanguageCode: 1033, Label: 'Standard' }],
                  UserLocalizedLabel: { LanguageCode: 1033, Label: 'Standard' },
                },
              }],
            },
          }],
        },
      }
    }
    throw new Error(`unexpected path ${response.path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  const result = await definition.execute(
    { resource: 'option_sets', entity: 'account', attribute: 'accountcategorycode' },
    {},
  )

  assert.match(result.text, /Standard/)
  assert.equal(calls[0].path, path)
  assert.match(String(calls[0].query.$filter), /LogicalName eq 'accountcategorycode'/)
  assert.match(String(calls[0].query.$select), /OptionSet/)
})

test('option_sets falls back to stringmaps when the metadata carries no OptionSet', async () => {
  const cast = "EntityDefinitions(LogicalName='account')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata"
  const { runtime, calls } = harness(({ path }) => {
    if (path === cast) return { data: { value: [{ LogicalName: 'accountcategorycode' }] } }
    if (path === 'stringmaps') {
      return {
        data: {
          value: [
            { attributevalue: 2, value: 'Standard', langid: 1033 },
            { attributevalue: 1, value: 'Preferred Customer', langid: 1033 },
          ],
        },
      }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  const result = await definition.execute(
    { resource: 'option_sets', entity: 'account', attribute: 'accountcategorycode' },
    {},
  )

  assert.match(result.text, /stringmaps/)
  assert.match(result.text, /Preferred Customer/)
  assert.match(result.text, /Standard/)
  const maps = calls.find((call) => call.path === 'stringmaps')
  assert.match(String(maps.query.$filter), /objecttypecode eq 'account'/)
  assert.match(String(maps.query.$filter), /attributename eq 'accountcategorycode'/)
})

test('solution components can name their rows, and unknown type numbers stay numbers', async () => {
  const { runtime, calls } = harness(({ path }) => {
    if (path === 'solutions') return { data: { value: [{ solutionid: 'sol-1', uniquename: 'Contoso', version: '1.0.0.0' }] } }
    if (path === 'solutioncomponents') {
      return {
        data: {
          value: [
            { solutioncomponentid: 'c1', componenttype: 61, objectid: 'wr-1' },
            { solutioncomponentid: 'c2', componenttype: 2, objectid: 'attr-1' },
            { solutioncomponentid: 'c3', componenttype: 10349, objectid: 'mystery-1' },
          ],
        },
      }
    }
    if (path === 'webresourceset(wr-1)') return { data: { name: 'contoso_/approval.js' } }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerSolution, runtime)

  const result = await definition.execute({ action: 'components', solution: 'Contoso', resolve: true }, {})

  assert.match(result.text, /Web 资源/)
  assert.match(result.text, /contoso_\/approval\.js/)
  assert.match(result.text, /列/)
  assert.match(result.text, /类型 10349/)
  // An attribute has no standalone key: its GUID stays, no invented name.
  assert.match(result.text, /attr-1/)
  assert.ok(calls.some((call) => call.path === 'webresourceset(wr-1)'))
})

test('entities supports startswith by filtering the table list locally', async () => {
  const { runtime, calls } = harness(({ path }) => {
    if (path === 'EntityDefinitions') {
      return {
        data: {
          value: [
            { LogicalName: 'account', EntitySetName: 'accounts' },
            { LogicalName: 'lvo_approvalstep', EntitySetName: 'lvo_approvalsteps' },
            { LogicalName: 'lvo_approvalprocesstemplate', EntitySetName: 'lvo_approvalprocesstemplates' },
          ],
        },
      }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  const result = await definition.execute({ resource: 'entities', filter: "startswith(LogicalName,'lvo_approval')" }, {})

  assert.match(result.text, /命中 2 张/)
  assert.match(result.text, /lvo_approvalstep/)
  // Some deployments reject $filter on EntityDefinitions: the pattern must never
  // leave the plugin as a query parameter.
  assert.equal(calls[0].query.$filter, undefined)
})

test('attributes reads the single column named by attribute= instead of all columns', async () => {
  const { runtime, calls } = harness(({ path }) => {
    if (/\/Attributes\(LogicalName='lvo_code'\)$/.test(path)) {
      return { data: { LogicalName: 'lvo_code', SchemaName: 'lvo_Code', AttributeType: 'String' } }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  const result = await definition.execute({ resource: 'attributes', entity: 'lvo_approvalstep', attribute: 'lvo_code' }, {})

  assert.match(result.text, /lvo_code/)
  assert.equal(calls.length, 1, 'one request for one column, not a full listing')
  assert.match(calls[0].path, /Attributes\(LogicalName='lvo_code'\)/)
})

test('a misspelt column is refused with the real candidates', async () => {
  const { runtime } = harness(({ path }) => {
    if (/\/Attributes\(LogicalName='lvo_cod'\)$/.test(path)) {
      return new Error("Dataverse 返回 400：Could not find a property named 'lvo_cod' on type 'Microsoft.Dynamics.CRM.lvo_approvalstep'.")
    }
    if (/\/Attributes$/.test(path)) {
      return {
        data: {
          value: [
            { LogicalName: 'lvo_code', SchemaName: 'lvo_Code', AttributeType: 'String' },
            { LogicalName: 'lvo_name', SchemaName: 'lvo_Name', AttributeType: 'String' },
          ],
        },
      }
    }
    throw new Error(`unexpected path ${path}`)
  })
  const definition = await tool(registerMetadataRead, runtime)

  await assert.rejects(
    () => definition.execute({ resource: 'attributes', entity: 'lvo_approvalstep', attribute: 'lvo_cod' }, {}),
    (error) => {
      assert.equal(error.code, 'attribute-not-found')
      assert.match(String(error.hint), /lvo_code/)
      return true
    },
  )
})
