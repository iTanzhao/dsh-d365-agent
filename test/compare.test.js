import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ATTRIBUTE_FIELDS,
  byLogicalName,
  diffKeyed,
  diffOptions,
  normalizeValue,
  optionValues,
  sortDiff,
  viewColumns,
} from '../lib/compare.js'

const attrs = (rows) => byLogicalName(rows.map((row) => ({ LogicalName: row.LogicalName, ...row })))

test('normalizeValue unwraps Label/RequiredLevel style objects', () => {
  assert.equal(normalizeValue({ Value: 'ApplicationRequired' }), 'ApplicationRequired')
  assert.equal(normalizeValue(undefined), null)
  assert.equal(normalizeValue(200), 200)
})

test('diffKeyed reports only-source, only-target and changed fields', () => {
  const source = attrs([
    { LogicalName: 'name', AttributeType: 'String', MaxLength: 200, RequiredLevel: { Value: 'ApplicationRequired' } },
    { LogicalName: 'old', AttributeType: 'String' },
  ])
  const target = attrs([
    { LogicalName: 'name', AttributeType: 'String', MaxLength: 100, RequiredLevel: { Value: 'None' } },
    { LogicalName: 'new', AttributeType: 'String' },
  ])
  const diff = sortDiff(diffKeyed(source, target, ATTRIBUTE_FIELDS))
  assert.deepEqual(diff.onlySource, ['old'])
  assert.deepEqual(diff.onlyTarget, ['new'])
  assert.equal(diff.changed.length, 1)
  assert.equal(diff.changed[0].name, 'name')
  const fields = diff.changed[0].fields.map((field) => field.field)
  assert.ok(fields.includes('MaxLength'))
  assert.ok(fields.includes('RequiredLevel'))
})

test('optionValues and diffOptions compare value→label maps', () => {
  const source = optionValues({
    OptionSet: {
      Options: [
        { Value: 1, Label: { LocalizedLabels: [{ Label: 'A' }] } },
        { Value: 2, Label: { LocalizedLabels: [{ Label: 'B' }] } },
      ],
    },
  })
  const target = optionValues({
    OptionSet: {
      Options: [
        { Value: 1, Label: { LocalizedLabels: [{ Label: 'A' }] } },
        { Value: 2, Label: { LocalizedLabels: [{ Label: 'Bee' }] } },
        { Value: 3, Label: { LocalizedLabels: [{ Label: 'C' }] } },
      ],
    },
  })
  const diff = diffOptions(source, target)
  assert.deepEqual(diff.missingInTarget, [])
  assert.deepEqual(diff.missingInSource, ['3'])
  assert.deepEqual(diff.relabeled, [{ value: '2', source: 'B', target: 'Bee' }])
})

test('viewColumns reads cell names from layoutxml', () => {
  const layout = '<grid><row id="x"><cell name="Name" width="300"/><cell name="createdon" width="125"/><cell name="name"/></row></grid>'
  assert.deepEqual(viewColumns(layout), ['createdon', 'name'])
  assert.deepEqual(viewColumns(null), [])
})
