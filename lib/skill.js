/**
 * Ships the bundled skills with the plugin.
 *
 * The Markdown under `skills/` is the only copy: versioned with the code,
 * reviewed like the code, registered into the Host `skills` registry on apply.
 * Installing the bundle is enough — nobody copies a file by hand.
 *
 * Skills are instructions, not executors: they may only combine `dv_*` calls
 * that already exist, and they can never widen the permission matrix.
 */
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILL_DIRS = ['d365-agent-changes', 'd365-agent-migration', 'd365-agent-metadata-compare']

function parseSkillFile(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { name: undefined, description: undefined, body: text.trim() }
  const front = {}
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at > 0) front[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return { name: front.name, description: front.description, body: text.slice(match[0].length).trim() }
}

/** One skill directory as a registration object, or undefined when missing. */
export function bundledSkill(dir) {
  const file = fileURLToPath(new URL(`../skills/${dir}/SKILL.md`, import.meta.url))
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  const { name, description, body } = parseSkillFile(text)
  if (!name || !description || !body) return undefined
  return {
    name,
    description,
    content: body,
    source: 'bundled',
    resourceBase: { kind: 'directory', path: dirname(file) },
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/** Every readable bundled skill, in registration order. */
export function bundledSkills() {
  return SKILL_DIRS.map(bundledSkill).filter(Boolean)
}

/** Register the bundled skills, following the service if it appears later. */
export function registerSkills(ctx) {
  const attach = (host) => {
    for (const skill of bundledSkills()) {
      host.effect(() => host.skills.register(skill))
    }
  }
  if (typeof ctx.inject === 'function') return ctx.inject(['skills'], attach)
  try {
    if (typeof ctx.get === 'function' && ctx.get('skills')) attach(ctx)
  } catch {
    // No skills service in this host; tools still load.
  }
  return () => {}
}
