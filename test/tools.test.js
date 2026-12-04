import { test } from 'node:test'
import assert from 'node:assert/strict'

import { Runtime } from '../lib/tool-runtime.js'

const MODULES = ['env', 'query', 'write', 'delete', 'access', 'state', 'whoami', 'search', 'org', 'webresource', 'attachment', 'metadata-read', 'metadata-write', 'solution', 'security', 'invoke', 'duplicate', 'job', 'diag', 'audit', 'view', 'workflow', 'pluginreg', 'import', 'form', 'diff', 'assess', 'fieldsecurity', 'chart', 'dashboard', 'sitemap', 'activity', 'queue', 'translate']

test('all 34 tools register unique, well-formed definitions', async () => {
  const definitions = []
  const ctx = { tools: { register(definition) { definitions.push(definition) } } }
  const runtime = new Runtime({})
  for (const name of MODULES) {
    const module = await import(`../tools/${name}.js`)
    await module.register(ctx, runtime)
  }
  assert.equal(definitions.length, 34)
  const names = definitions.map((definition) => definition.name)
  assert.equal(new Set(names).size, names.length)
  for (const definition of definitions) {
    assert.match(definition.name, /^dv_[a-z_]+$/)
    assert.equal(definition.parameters.type, 'object')
    assert.equal(typeof definition.output.render, 'function')
    assert.equal(typeof definition.execute, 'function')
  }
})


