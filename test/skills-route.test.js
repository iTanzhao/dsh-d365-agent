import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { registerRoutes } from '../lib/webui.js'

const exists = async (path) => access(path).then(() => true, () => false)

/** Minimal host plumbing: capture the route definitions instead of serving them. */
function harness(config) {
  const routes = []
  const connection = {
    fetch: {
      register: (definition) => {
        routes.push(definition)
        return () => {}
      },
    },
  }
  const runtime = {
    dataDir: config.dataDir,
    cfg: async () => config,
    saveConfig: async (next) => {
      Object.assign(config, next)
    },
    updateConfig: async (mutate) => {
      const next = structuredClone(config)
      const result = await mutate(next)
      Object.assign(config, next)
      return result
    },
    audit: { record: async () => {} },
  }
  registerRoutes({ runtime, connection, origin: 'http://127.0.0.1:8080' })
  const route = routes.find((item) => item.path === '/api/d365-agent/skills')
  assert.ok(route, 'skills route must be registered')
  const call = async (method, body) => {
    const request = {
      method,
      headers: new Headers({ 'x-d365-agent-write': '1' }),
      json: async () => body,
    }
    const response = await route.fetch(request)
    return { status: response.status, data: await response.json().catch(() => null) }
  }
  return { call, config }
}

const SKILL = `---\nname: d365-agent-nitrogen-approvalengine\ndescription: test skill for the copy model\n---\n\nSteps here.\n`

test('adding a local skill copies it into the data dir; removing deletes that copy only', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-copy-'))
  const sourceDir = await mkdtemp(join(tmpdir(), 'd365-agent-origin-'))
  const source = join(sourceDir, 'nitrogen.md')
  await writeFile(source, SKILL, 'utf8')

  const { call } = harness({ dataDir, skills: { disabled: [], added: [] } })
  const copy = join(dataDir, 'skills', basename(source))

  let added = await call('POST', { action: 'add', path: source })
  assert.equal(added.status, 200, JSON.stringify(added.data))
  assert.equal(await exists(copy), true, 'the picked file must be copied into the data dir')

  let listed = await call('GET')
  assert.equal(listed.data.skills.some((skill) => skill.id === 'd365-agent-nitrogen-approvalengine'), true)

  const removed = await call('POST', { action: 'remove', path: copy })
  assert.equal(removed.status, 200, JSON.stringify(removed.data))
  assert.equal(await exists(copy), false, 'removing must delete the copy')
  assert.equal(await exists(source), true, 'removing must never touch the picked original')

  // The regression the user hit: re-adding the same file after removal.
  added = await call('POST', { action: 'add', path: source })
  assert.equal(added.status, 200, JSON.stringify(added.data))
  assert.equal(await exists(copy), true)
  assert.equal(await readFile(copy, 'utf8'), SKILL)
})

test('removing a legacy added path only delists it and keeps the file', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'd365-agent-legacy-'))
  const sourceDir = await mkdtemp(join(tmpdir(), 'd365-agent-legacy-src-'))
  const source = join(sourceDir, 'legacy.md')
  await writeFile(source, `---\nname: legacy-skill\ndescription: older config style\n---\n\nBody`, 'utf8')

  const { call } = harness({ dataDir, skills: { disabled: [], added: [source] } })
  let listed = await call('GET')
  assert.equal(listed.data.skills.some((skill) => skill.id === 'legacy-skill'), true)

  const removed = await call('POST', { action: 'remove', path: source })
  assert.equal(removed.status, 200, JSON.stringify(removed.data))
  assert.equal(await exists(source), true)
  listed = await call('GET')
  assert.equal(listed.data.skills.some((skill) => skill.id === 'legacy-skill'), false)
})
