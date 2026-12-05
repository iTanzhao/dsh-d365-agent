import test from 'node:test'
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { assertDataverseUrl } from '../lib/tool-runtime.js'
import { directAccessReason } from '../lib/direct-access.js'
import { capabilityForRelationship, capabilityForWritePath } from '../lib/relationships.js'
import { capabilityForSecurityPath } from '../lib/security-entities.js'
import { assertIdentifier, json } from '../lib/format.js'
import { readZip } from '../lib/zip.js'

test('assertDataverseUrl allows official Dataverse clouds and rejects lookalike/SSRF hosts', () => {
  assert.equal(assertDataverseUrl('https://contoso.crm5.dynamics.com/'), 'https://contoso.crm5.dynamics.com')
  assert.equal(assertDataverseUrl('https://contoso.crm.dynamics.cn'), 'https://contoso.crm.dynamics.cn')
  assert.equal(assertDataverseUrl('https://contoso.crm.microsoftdynamics.us'), 'https://contoso.crm.microsoftdynamics.us')

  assert.throws(() => assertDataverseUrl('https://dynamics.attacker.com'), /受信任|Dataverse/)
  assert.throws(() => assertDataverseUrl('http://contoso.crm5.dynamics.com'), /无效环境地址|HTTPS/)
  assert.throws(() => assertDataverseUrl('https://169.254.169.254'), /受信任|无效/)
})

test('directAccessReason blocks China and US Gov Dataverse domains', () => {
  assert.ok(directAccessReason('web_fetch', { url: 'https://org.crm.dynamics.cn/api/data/v9.2/accounts' }))
  assert.ok(directAccessReason('pwsh', { command: 'curl https://org.crm.microsoftdynamics.us/api/data/v9.2/WhoAmI' }))
  assert.equal(directAccessReason('web_fetch', { url: 'https://example.com/api' }), undefined)
})

test('relationship and security-entity backstops decode URL encoding and ignore case', () => {
  assert.equal(capabilityForRelationship('SystemUserRoles_Association'), 'security.write')
  assert.equal(capabilityForRelationship('systemuser%72oles_association'), 'security.write')
  assert.equal(
    capabilityForWritePath('accounts(00000000-0000-0000-0000-000000000001)/SystemUserRoles_Association/$ref', 'POST'),
    'security.write',
  )
  assert.equal(
    capabilityForSecurityPath('sys%74emusers(00000000-0000-0000-0000-000000000001)/systemuserroles_association/$ref', 'POST'),
    'security.write',
  )
})

test('assertIdentifier rejects OData injection characters', () => {
  assert.equal(assertIdentifier('accountid', 'field'), 'accountid')
  assert.throws(() => assertIdentifier("name eq 'x' or 1 eq 1", 'field'), /无效/)
  assert.throws(() => assertIdentifier('account/../../roles', 'field'), /无效/)
})

test('json() produces compact single-line output and truncates above limit', () => {
  const out = json({ a: 1, b: 'two' })
  assert.equal(out, '{"a":1,"b":"two"}')
  const big = json({ data: 'x'.repeat(200) }, 50)
  assert.match(big, /已截断/)
})

test('readZip rejects truncated or out-of-bounds zip buffers safely', () => {
  assert.throws(() => readZip(Buffer.from('not-a-zip')), /ZIP/)
  // Craft a minimal invalid local file header claiming an oversized entry
  const compressed = deflateRawSync(Buffer.from('hello'))
  const name = Buffer.from('a.txt')
  const lf = Buffer.alloc(30 + name.length + compressed.length)
  lf.writeUInt32LE(0x04034b50, 0)
  lf.writeUInt16LE(8, 8)
  lf.writeUInt32LE(compressed.length, 18)
  lf.writeUInt32LE(60 * 1024 * 1024, 22) // 60 MB > 50 MB limit
  lf.writeUInt16LE(name.length, 26)
  name.copy(lf, 30)
  compressed.copy(lf, 30 + name.length)

  const cd = Buffer.alloc(46 + name.length)
  cd.writeUInt32LE(0x02014b50, 0)
  cd.writeUInt16LE(8, 10)
  cd.writeUInt32LE(compressed.length, 20)
  cd.writeUInt32LE(60 * 1024 * 1024, 24)
  cd.writeUInt16LE(name.length, 28)
  cd.writeUInt32LE(0, 42)
  name.copy(cd, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(lf.length, 16)

  assert.throws(() => readZip(Buffer.concat([lf, cd, eocd])), /上限/)
})
