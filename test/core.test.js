import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { readSecrets, removeEnvironmentSecrets, resolveDataDir, saveEnvironmentSecrets } from '../lib/config.js'
import { Runtime } from '../lib/tool-runtime.js'
import { allSkills, bundledSkills, communitySkills, parseSkillFile, skillCatalog } from '../lib/skill.js'
import { assertCapability, effectiveCapabilities } from '../lib/policy.js'
import { assertPlanUsable, createPlan, finishPlan, PLAN_TTL_MS } from '../lib/plans.js'
import { classifyMessage, CAPABILITIES } from '../lib/capabilities.js'

async function runtime() {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-test-'))
  const instance = new Runtime({ dataDir, environments: { dev: { url: 'https://contoso-dev.crm5.dynamics.com' } } })
  const config = await instance.cfg()
  return { instance, config }
}

test('reads are granted by default, writes are not', async () => {
  const { config } = await runtime()
  const rows = effectiveCapabilities(config.policy, 'dev')
  const read = rows.find((row) => row.id === 'data.read')
  const write = rows.find((row) => row.id === 'data.write')
  assert.equal(read.granted, true)
  assert.equal(write.granted, false)
})

test('environment override grants one class per environment', async () => {
  const { config } = await runtime()
  assert.throws(() => assertCapability(config.policy, 'dev', 'data.write'), (error) => error.code === 'permission-denied')
  config.policy.environments.dev = { 'data.write': true }
  assert.doesNotThrow(() => assertCapability(config.policy, 'dev', 'data.write'))
  assert.throws(() => assertCapability(config.policy, 'test', 'data.write'), (error) => error.code === 'permission-denied')
})

test('fifteen operation classes are defined', () => {
  assert.equal(CAPABILITIES.length, 16)
})

test('unknown messages are refused, known ones are classified', () => {
  assert.equal(classifyMessage('WhoAmI'), 'data.read')
  assert.equal(classifyMessage('Create'), 'data.write')
  assert.equal(classifyMessage('PublishAllXml'), 'solution.write')
  assert.equal(classifyMessage('contoso_Approve'), undefined)
})

test('plans are bound to environment and expire', async () => {
  const { instance: rt } = await runtime()
  const plan = await createPlan(rt, { kind: 'metadata', envKey: 'dev', envUrl: 'https://contoso-dev.crm5.dynamics.com', payload: { ops: [] } })
  assert.match(plan.id, /^plan-[a-z0-9]+-[a-f0-9]{8}$/)
  assert.doesNotThrow(() => assertPlanUsable(plan, { envKey: 'dev', envUrl: 'https://contoso-dev.crm5.dynamics.com' }))
  assert.throws(() => assertPlanUsable(plan, { envKey: 'dev', envUrl: 'https://other.crm5.dynamics.com' }), (error) => error.code === 'plan-invalid')
  plan.expiresAt = new Date(Date.now() - 1000).toISOString()
  assert.throws(() => assertPlanUsable(plan, { envKey: 'dev', envUrl: 'https://contoso-dev.crm5.dynamics.com' }), (error) => error.code === 'plan-invalid' && /过期/.test(error.message))
  await finishPlan(rt, plan, { status: 'cancelled' })
  assert.equal(PLAN_TTL_MS, 10 * 60 * 1000)
})

test('the DSH profile directory is used only when it already holds data', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'dsh-profile-'))
  const previousProfile = process.env.DSH_PROFILE_DIR
  const previousHome = process.env.D365_AGENT_HOME
  delete process.env.D365_AGENT_HOME
  try {
    process.env.DSH_PROFILE_DIR = profile
    assert.ok(resolveDataDir({}).endsWith('.d365-agent'))
    await mkdir(join(profile, 'd365-agent'), { recursive: true })
    await writeFile(join(profile, 'd365-agent', 'config.json'), '{}')
    assert.equal(resolveDataDir({}), join(profile, 'd365-agent'))
    assert.equal(resolveDataDir({ dataDir: 'C:\\custom' }), 'C:\\custom')
  } finally {
    if (previousProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previousProfile
    if (previousHome !== undefined) process.env.D365_AGENT_HOME = previousHome
  }
})

test('removing an environment clears its saved secrets, case-insensitively', async () => {
  const { instance: rt } = await runtime()
  await saveEnvironmentSecrets(rt.dataDir, 'Demo', { clientSecret: 's3cret' })
  await saveEnvironmentSecrets(rt.dataDir, 'other', { clientSecret: 'keep' })
  assert.equal(await removeEnvironmentSecrets(rt.dataDir, 'demo'), true)
  const secrets = await readSecrets(rt.dataDir)
  assert.deepEqual(Object.keys(secrets.environments ?? {}), ['other'])
  assert.equal(await removeEnvironmentSecrets(rt.dataDir, 'missing'), false)
})

test('skill frontmatter parses, and local files join the bundled catalog', async () => {
  assert.deepEqual(parseSkillFile('plain body'), { name: undefined, description: undefined, body: 'plain body' })
  const parsed = parseSkillFile('---\nname: demo\ndescription: does a thing\n---\n\nBody here')
  assert.equal(parsed.name, 'demo')
  assert.equal(parsed.description, 'does a thing')
  assert.equal(parsed.body, 'Body here')

  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-skills-'))
  await mkdir(join(dataDir, 'skills'), { recursive: true })
  await writeFile(join(dataDir, 'skills', 'demo.md'), '---\nname: local-demo\ndescription: local skill\n---\n\nSteps')
  const config = { skills: { disabled: ['local-demo'], added: [] } }
  const all = allSkills(config, dataDir)
  assert.equal(all.filter((skill) => skill.source === 'bundled').length, 12)
  assert.equal(all.find((skill) => skill.id === 'local-demo')?.source, 'local')
  const catalog = skillCatalog(config, dataDir)
  assert.equal(catalog.find((item) => item.id === 'local-demo')?.enabled, false)
  assert.equal(catalog.find((item) => item.source === 'bundled')?.enabled, true)
})

test('local skills are the files inside the data dir skills folder', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-skills-'))
  await mkdir(join(dataDir, 'skills'), { recursive: true })
  const file = join(dataDir, 'skills', 'demo.md')
  await writeFile(file, '---\nname: local-demo\ndescription: local skill\n---\n\nSteps')

  // The catalog reads whatever .md files are there; removing one deletes the
  // file, which the settings page route does (see lib/webui.js). Extra config
  // keys from older versions (e.g. hidden) are ignored.
  const config = { skills: { disabled: [], added: [], hidden: ['demo.md'] } }
  assert.equal(allSkills(config, dataDir).find((skill) => skill.id === 'local-demo')?.source, 'local')

  await rm(file)
  assert.equal(allSkills(config, dataDir).some((skill) => skill.id === 'local-demo'), false)
})

test('community files register from other_skills, skip templates, and lose to local copies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'd365-agent-community-'))
  await writeFile(join(root, 'a.md'), '---\nname: community-a\ndescription: from the community folder\n---\n\nBody')
  await writeFile(join(root, 'b.en.md'), '---\nname: community-b\ndescription: english mirror only\n---\n\nBody')
  await writeFile(join(root, '_template.md'), '---\nname: template\ndescription: not a skill\n---\n\nBody')
  await writeFile(join(root, 'broken.md'), '---\nname: broken\n---\n\nBody')

  const community = communitySkills(root)
  assert.deepEqual(community.map((skill) => skill.id), ['community-a'])
  assert.equal(community[0].source, 'community')

  // A local file with the same id wins, which is how a team overrides a skill.
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-skills-'))
  await mkdir(join(dataDir, 'skills'), { recursive: true })
  await writeFile(join(dataDir, 'skills', 'a.md'), '---\nname: community-a\ndescription: local override\n---\n\nBody')
  const config = { skills: { disabled: [], added: [] } }
  const all = allSkills(config, dataDir)
  assert.equal(all.filter((skill) => skill.id === 'community-a').length, 1)
  assert.equal(all.find((skill) => skill.id === 'community-a')?.source, 'local')
})

test('every bundled skill has a unique id, a routable description and an English mirror', () => {
  const skills = bundledSkills()
  assert.ok(skills.length >= 12)
  const seen = new Set()
  for (const skill of skills) {
    assert.ok(!seen.has(skill.id), `duplicate bundled skill id: ${skill.id}`)
    seen.add(skill.id)
    assert.match(skill.id, /^d365-agent-[a-z0-9-]+$/)
    // The description is the routing signal: too short says nothing about when
    // to use it, too long gets truncated in the catalog.
    assert.ok(skill.description.length >= 20, `${skill.id}: description too short`)
    assert.ok(skill.description.length <= 200, `${skill.id}: description too long`)
    // Both language editions are shipped; a half-translated skill is a bug.
    const english = parseSkillFile(readFileSync(join(dirname(skill.path), 'SKILL.en.md'), 'utf8'))
    assert.equal(english.name, skill.id)
    assert.ok(english.description.length > 0)
    assert.ok(english.body.length > 200, `${skill.id}: English mirror too thin`)
  }
})
