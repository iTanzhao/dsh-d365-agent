import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { applyViewQuery, buildFilter } from '../lib/view-fetch.js'
import { capabilityForEntity } from '../lib/security-entities.js'
import { register as registerForm } from '../tools/form.js'
import { register as registerQuery } from '../tools/query.js'
import { register as registerMetadataWrite } from '../tools/metadata-write.js'
import { register as registerSolution } from '../tools/solution.js'
import { loadPlan } from '../lib/plans.js'

const ENV = { url: 'https://contoso-build.crm5.dynamics.com', tenantId: 'tenant', clientId: 'client' }

/** Runtime stub that records requests so a test can assert the exact wire shape. */
function stubRuntime(dataDir, { confirm = true, solutions = [], request } = {}) {
  const calls = []
  const runtime = {
    dataDir,
    inline: {},
    calls,
    cfg: async () => ({
      defaultEnvironment: 'build',
      environments: { build: ENV },
      policy: { environments: { build: { 'metadata.write': true, 'metadata.read': true, 'solution.write': true, 'data.write': true } } },
    }),
    findEnv: async () => ({ key: 'build', env: ENV }),
    confirm: async () => confirm,
    audit: { record: async () => {} },
    gateway: {
      request: async (envKey, env, options) => {
        calls.push(options)
        if (request) return request(options, calls)
        return { data: { value: [] } }
      },
      getAll: async (envKey, env, set, options = {}) => {
        calls.push({ path: set, ...options })
        if (request) return request({ path: set, ...options }, calls)
        return { value: solutions, nextLink: null, truncated: false, remainingInPage: 0, pageSize: solutions.length }
      },
    },
  }
  return runtime
}

async function capture(register, runtime) {
  let definition
  const ctx = { tools: { register: (value) => { definition = value } }, log: { info() {} } }
  await register(ctx, runtime)
  return definition
}

// ---------------------------------------------------------------- view-fetch

test('solution-level tables are classified as solution.write, not data.write', () => {
  assert.equal(capabilityForEntity('publishers'), 'solution.write')
  assert.equal(capabilityForEntity('solutions'), 'solution.write')
  assert.equal(capabilityForEntity('accounts'), undefined)
})

test('buildFilter: and binds tighter than or, null becomes operator="null"', () => {
  const filter = buildFilter("lvo_a eq 1 and lvo_b ne 'x' or lvo_c null")
  assert.equal(filter, '<filter type="or">'
    + '<filter type="and"><condition attribute="lvo_a" operator="eq" value="1" /><condition attribute="lvo_b" operator="ne" value="x" /></filter>'
    + '<filter type="and"><condition attribute="lvo_c" operator="null" /></filter>'
    + '</filter>')
})

test('buildFilter refuses operators outside the subset', () => {
  assert.throws(() => buildFilter("lvo_name like '%a%'"), /只支持 `列 op 值`/)
  assert.throws(() => buildFilter('lvo_name eq 1 and (lvo_a eq 2 or lvo_b eq 3)'), /看不懂的条件/)
})

const VIEW_XML = '<fetch version="1.0"><entity name="lvo_thing">'
  + '<attribute name="lvo_thingid" /><attribute name="lvo_name" /><order attribute="lvo_name" descending="false" />'
  + '<filter type="and"><condition attribute="statecode" operator="eq" value="0" /></filter>'
  + '<link-entity name="lvo_other" from="lvo_otherid" to="lvo_otherid" link-type="inner">'
  + '<attribute name="lvo_code" /><filter type="and"><condition attribute="lvo_active" operator="eq" value="1" /></filter>'
  + '</link-entity></entity></fetch>'

test('applyViewQuery replaces only the root filter and keeps link-entity filters', () => {
  const xml = applyViewQuery(VIEW_XML, { filter: 'lvo_active eq 0', orderby: 'lvo_name desc' })
  assert.match(xml, /<condition attribute="lvo_active" operator="eq" value="0" \/>/)
  assert.doesNotMatch(xml, /<condition attribute="statecode" operator="eq" value="0" \/>/)
  // The join's own filter is not the view's filter and must survive.
  assert.match(xml, /link-entity[^]*?<condition attribute="lvo_active" operator="eq" value="1" \/>/)
  assert.match(xml, /<order attribute="lvo_name" descending="true" \/>/)
})

test('applyViewQuery refuses when the fetchxml root table is not the requested one', () => {
  assert.throws(() => applyViewQuery(VIEW_XML, { filter: 'lvo_active eq 1', entity: 'lvo_other' }), /根表是 lvo_thing/)
})

// ------------------------------------------------------------ metadata-write

test('plan-create-key plans an alternate key and execute POSTs it', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-key-'))
  const runtime = stubRuntime(dataDir)
  const tool = await capture(registerMetadataWrite, runtime)
  try {
    const planned = await tool.execute({ action: 'plan-create-key', entity: 'lvo_thing', schemaName: 'lvo_Code', columns: ['lvo_code'] }, {})
    assert.match(planned.text, /新建备用键：lvo_thing\.lvo_Code/)
    const planId = /plan-[A-Za-z0-9-]+/.exec(planned.text)[0]
    const plan = await loadPlan({ dataDir }, planId)
    assert.equal(plan.payload.ops[0].op, 'create-key')
    assert.equal(plan.payload.ops[0].columns[0], 'lvo_code')

    await tool.execute({ action: 'execute', planId, publish: false }, {})
    const post = runtime.calls.find((call) => call.method === 'POST' && call.path === "EntityDefinitions(LogicalName='lvo_thing')/Keys")
    assert.ok(post, 'key POST missing')
    assert.equal(post.body.SchemaName, 'lvo_Code')
    assert.deepEqual(post.body.KeyAttributes, ['lvo_code'])
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('plan-create-custom-api plans parameters and execute POSTs api, params and responses', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-api-'))
  const runtime = stubRuntime(dataDir, {
    request(options) {
      if (options.path === 'customapis' && options.method === 'POST') return { data: {} }
      if (options.path === 'customapis') return { data: { value: [{ customapiid: '11111111-1111-1111-1111-111111111111' }] } }
      return { data: {} }
    },
  })
  const tool = await capture(registerMetadataWrite, runtime)
  try {
    const planned = await tool.execute({
      action: 'plan-create-custom-api',
      schemaName: 'lvo_Calc',
      displayName: 'Calc',
      bindingType: 'entity',
      boundEntity: 'account',
      isFunction: true,
      requestParameters: [{ name: 'Target', type: 'entityreference' }, { name: 'Factor', type: 'integer', optional: true }],
      responseProperties: [{ name: 'Total', type: 'decimal' }],
    }, {})
    assert.match(planned.text, /新建自定义 API：lvo_Calc/)
    assert.match(planned.text, /函数（GET）/)
    const planId = /plan-[A-Za-z0-9-]+/.exec(planned.text)[0]

    await tool.execute({ action: 'execute', planId }, {})
    const create = runtime.calls.find((call) => call.method === 'POST' && call.path === 'customapis')
    assert.equal(create.body.uniquename, 'lvo_Calc')
    assert.equal(create.body.bindingtype, 1)
    assert.equal(create.body.boundentitylogicalname, 'account')
    assert.equal(create.body.isfunction, true)

    const params = runtime.calls.filter((call) => call.method === 'POST' && call.path === 'customapirequestparameters')
    assert.equal(params.length, 2)
    assert.equal(params[1].body.isoptional, true)
    assert.match(params[0].body['customapiid@odata.bind'], /customapis\(11111111/)
    const responses = runtime.calls.filter((call) => call.method === 'POST' && call.path === 'customapiresponseproperties')
    assert.equal(responses.length, 1)
    assert.equal(responses[0].body.type, 2)

    // A custom API has no entity to scope a publish to: it publishes wholesale.
    assert.ok(runtime.calls.some((call) => call.path === 'PublishAllXml'))
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('plan-create-custom-api rejects unknown member types and bindings', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-api-'))
  const tool = await capture(registerMetadataWrite, stubRuntime(dataDir))
  try {
    await assert.rejects(
      tool.execute({ action: 'plan-create-custom-api', schemaName: 'lvo_Calc', requestParameters: [{ name: 'X', type: 'binary' }] }, {}),
      /不支持的请求参数类型：binary/,
    )
    await assert.rejects(
      tool.execute({ action: 'plan-create-custom-api', schemaName: 'lvo_Calc', bindingType: 'weird' }, {}),
      /不支持的绑定类型：weird/,
    )
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

// ------------------------------------------------------------------ solution

test('create-patch bumps the version and refuses a version not above the parent', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-patch-'))
  const solutions = [{ solutionid: '22222222-2222-2222-2222-222222222222', uniquename: 'lvo_Base', friendlyname: 'Base', version: '1.0.0.0', parentsolutionid: null }]
  const byFilter = (filter) => (String(filter).includes('lvo_Base_P1') ? [] : solutions)
  const runtime = stubRuntime(dataDir, {
    solutions,
    request(options) {
      if (options.path === 'solutions') {
        return { value: byFilter(options.query?.$filter), nextLink: null, truncated: false }
      }
      return { data: {} }
    },
  })
  const tool = await capture(registerSolution, runtime)
  try {
    await assert.rejects(
      tool.execute({ action: 'create-patch', solution: 'lvo_Base_P1', parent: 'lvo_Base', version: '1.0.0.0' }, {}),
      /补丁版本必须大于父解决方案版本/,
    )
    const planned = await tool.execute({ action: 'create-patch', solution: 'lvo_Base_P1', parent: 'lvo_Base' }, {})
    assert.match(planned.text, /已创建补丁 lvo_Base_P1（1\.0\.0\.1，父：lvo_Base）/)
    const clone = runtime.calls.find((call) => call.path === 'CloneAsPatch')
    assert.equal(clone.body.VersionNumber, '1.0.0.1')
    assert.equal(clone.body.ParentSolutionUniqueName, 'lvo_Base')
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

test('promote refuses a solution that is not a patch', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-promote-'))
  const solutions = [{ solutionid: '33333333-3333-3333-3333-333333333333', uniquename: 'lvo_Base', version: '1.0.0.0', parentsolutionid: null }]
  const runtime = stubRuntime(dataDir, {
    solutions,
    request(options) {
      if (options.path === 'solutions') return { value: solutions, nextLink: null, truncated: false }
      return { data: {} }
    },
  })
  const tool = await capture(registerSolution, runtime)
  try {
    await assert.rejects(tool.execute({ action: 'promote', solution: 'lvo_Base' }, {}), /不是补丁（没有父解决方案）/)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

// ------------------------------------------------------------- dv_form add-tab

const FORM_ID = '44444444-4444-4444-4444-444444444444'
const FORM_XML = '<form><tabs><tab name="general" showlabel="true" verticallayout="true">'
  + '<labels><label description="常规" languagecode="1033" /></labels>'
  + '<columns><column width="100%"><sections><section name="general_section" showlabel="false" showbar="false">'
  + '<labels><label description="General" languagecode="1033" /></labels>'
  + '<rows><row><cell id="lvo_name" showlabel="true" locklevel="0">'
  + '<labels><label description="名称" languagecode="1033" /></labels>'
  + '<control id="lvo_name" classid="{4273edbd-AC1D-40d3-9FB2-095C621B552D}" datafieldname="lvo_name" disabled="false" />'
  + '</cell></row></rows></section></sections></column></columns></tab></tabs></form>'

test('dv_form add-tab clones a real tab, patches it and publishes', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-form-'))
  let patched = ''
  const runtime = stubRuntime(dataDir, {
    request(options) {
      if (options.method === 'PATCH') {
        patched = options.body.formxml
        return { status: 204 }
      }
      if (options.path === `systemforms(${FORM_ID})`) {
        return { data: { formid: FORM_ID, name: 'Main', type: 2, objecttypecode: 'lvo_thing', formxml: patched || FORM_XML } }
      }
      if (String(options.path).endsWith('/Attributes')) {
        return { data: { value: [{ LogicalName: 'lvo_name', AttributeType: 'String' }] } }
      }
      return { data: {} }
    },
  })
  const tool = await capture(registerForm, runtime)
  try {
    const out = await tool.execute({
      action: 'update',
      id: FORM_ID,
      op: 'add-tab',
      name: 'lvo_details',
      displayName: '明细信息',
    }, {})
    assert.match(out.text, /新增 tab：明细信息（lvo_details）/)
    // The new tab carries the cloned tab's shape, with the new name and label.
    assert.match(patched, /<tab name="lvo_details"[^>]*>/)
    assert.match(patched, /<label description="明细信息"/)
    // The original tab is still there, cells included.
    assert.match(patched, /<tab name="general"/)
    assert.match(patched, /datafieldname="lvo_name"/)
    assert.ok(runtime.calls.some((call) => call.path === 'PublishXml'), 'publishes after the patch')
    assert.ok(runtime.calls.some((call) => call.method === 'PATCH' && call.capability === 'metadata.write'))
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------- dv_query action=group

test('dv_query action=group asks the server to group by the named fields', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-ext-group-'))
  const runtime = stubRuntime(dataDir, {
    request(options) {
      if (String(options.path).startsWith('EntityDefinitions')) {
        return { data: { value: [{ LogicalName: 'account', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid' }] } }
      }
      if (options.path === 'accounts') {
        return { value: [{ statuscode: 1, count: 3 }, { statuscode: 2, count: 5 }], nextLink: null, truncated: false, pageSize: 2, remainingInPage: 0 }
      }
      return { data: { value: [] } }
    },
  })
  const tool = await capture(registerQuery, runtime)
  try {
    const out = await tool.execute({ action: 'group', entity: 'account', fields: ['statuscode'], aggregate: 'count' }, {})
    assert.match(out.text, /statuscode/)
    assert.match(out.text, /3/)
    assert.match(out.text, /5/)
    const aggregateCall = runtime.calls.find((call) => call.path === 'accounts')
    assert.match(String(aggregateCall.query.$apply), /^groupby\(\(statuscode,aggregate\(\$count as count\)\)\)$/)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
