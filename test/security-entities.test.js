import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  SENSITIVE_ENTITIES,
  capabilityForEntity,
  capabilityForSecurityPath,
} from '../lib/security-entities.js'

test('security administration tables require security.write', () => {
  for (const name of ['systemuser', 'systemusers', 'role', 'roles', 'fieldpermission', 'fieldpermissions', 'team', 'teams', 'businessunit', 'fieldsecurityprofile']) {
    assert.equal(capabilityForEntity(name), 'security.write', name)
  }
  assert.equal(capabilityForEntity('account'), undefined)
  assert.equal(capabilityForEntity('新_审批'), undefined)
  assert.ok(SENSITIVE_ENTITIES.size >= 10)
})

test('security writes are matched by path, reads are left alone', () => {
  assert.equal(capabilityForSecurityPath('roles(0f1e)', 'PATCH'), 'security.write')
  assert.equal(capabilityForSecurityPath('/systemusers(a)/systemuserroles_association/$ref', 'POST'), 'security.write')
  assert.equal(capabilityForSecurityPath('fieldpermissions(1234)', 'DELETE'), 'security.write')
  assert.equal(capabilityForSecurityPath('roles?$select=name', 'GET'), undefined)
  assert.equal(capabilityForSecurityPath('accounts(1)', 'PATCH'), undefined)
  assert.equal(capabilityForSecurityPath('', 'POST'), undefined)
})
