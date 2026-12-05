/**
 * Skills: Markdown instructions that combine the `dv_*` tools.
 *
 * Three sources on disk, one registry:
 *   - local:     `${dataDir}/skills/*.md` and any file listed in
 *                `config.skills.added` — anything you wrote yourself;
 *   - community: `other_skills/*.md` in this repository — skills contributed by
 *                other people and accepted through review;
 *   - bundled:   shipped under `skills/`, one directory per skill holding a
 *                `SKILL.md`, maintained by the project.
 *
 * Priority when two files claim the same id: local > community > bundled. The
 * more personal copy wins, so a team can override a bundled skill without
 * forking the project.
 *
 * A skill is instructions, not an executor: it may only combine `dv_*` calls
 * that already exist, and it can never widen the permission matrix. Enabling
 * or disabling one only changes what the model is offered at session start —
 * it is local settings, not a capability gate.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKILLS_ROOT = fileURLToPath(new URL('../skills', import.meta.url))
const COMMUNITY_ROOT = fileURLToPath(new URL('../other_skills', import.meta.url))

/**
 * Bundled skill directories, discovered on disk: one folder per skill holding
 * `SKILL.md`. Adding a skill therefore needs no code change — drop the folder
 * in, and it is offered at the next session start.
 */
export function bundledSkillDirs() {
  try {
    return readdirSync(SKILLS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(SKILLS_ROOT, entry.name, 'SKILL.md')))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** Frontmatter (name/description) plus body. Tolerant: no frontmatter = no id. */
const MAX_SKILL_BODY = 64 * 1024

export function parseSkillFile(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!match) return { name: undefined, description: undefined, body: text.trim() }
  const front = {}
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at > 0) front[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return { name: front.name, description: front.description, body: text.slice(match[0].length).trim() }
}

/** Skills are injected as prompt text: cap the body so one file cannot eat the window. */
function cappedBody(body) {
  if (body.length <= MAX_SKILL_BODY) return body
  return `${body.slice(0, MAX_SKILL_BODY)}\n\n[内容已截断：技能正文超过 ${MAX_SKILL_BODY / 1024}KB，剩余部分未注入。请拆分技能或删减正文。]`
}

/** Read one Markdown file into a registration object, or undefined. */
function skillFromFile(file, source) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  const { name, description, body } = parseSkillFile(text)
  if (!name || !description || !body) return undefined
  return {
    id: name,
    name,
    description,
    content: cappedBody(body),
    source,
    path: file,
    resourceBase: { kind: 'directory', path: dirname(file) },
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/** One bundled skill directory, or undefined when missing/unreadable. */
export function bundledSkill(dir) {
  const file = fileURLToPath(new URL(`../skills/${dir}/SKILL.md`, import.meta.url))
  return skillFromFile(file, 'bundled')
}

/** Every readable bundled skill, in registration order. */
export function bundledSkills() {
  return bundledSkillDirs().map(bundledSkill).filter(Boolean)
}

/** Local Markdown: the data-dir skills folder plus explicitly added files. */
export function localSkills(config, dataDir) {
  const settings = config?.skills ?? {}
  const files = []
  // A local skill is a file inside <dataDir>/skills. "Add" copies the file the
  // user picked into that folder, so removing it only deletes that copy and the
  // user's original never moves. `added` is kept for older configs whose paths
  // point outside the folder; those files are read in place.
  const folder = join(dataDir, 'skills')
  if (existsSync(folder)) {
    for (const entry of readdirSync(folder)) {
      if (!entry.toLowerCase().endsWith('.md')) continue
      files.push(join(folder, entry))
    }
  }
  for (const path of settings.added ?? []) {
    if (typeof path === 'string' && path.trim()) files.push(resolve(path.trim()))
  }
  const seen = new Set()
  return files
    .map((file) => skillFromFile(file, 'local'))
    .filter((skill) => {
      if (!skill || seen.has(skill.id)) return false
      seen.add(skill.id)
      return true
    })
}

/**
 * Community skills: `other_skills/*.md` in this checkout. Flat files only —
 * a contributed skill is one Markdown file, so review means reading one file.
 * Files starting with `_` (templates) and `*.en.md` (English mirrors, metadata
 * only) are not registered.
 */
export function communitySkills(root = COMMUNITY_ROOT) {
  let names = []
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name.toLowerCase().endsWith('.md'))
      .filter((name) => !name.startsWith('_'))
      .filter((name) => !/\.en\.md$/i.test(name))
      .sort()
  } catch {
    return []
  }
  const seen = new Set()
  return names
    .map((name) => skillFromFile(join(root, name), 'community'))
    .filter((skill) => {
      if (!skill || seen.has(skill.id)) return false
      seen.add(skill.id)
      return true
    })
}

/**
 * Everything the model may be offered, in priority order: your own files win
 * over community contributions, which win over the project's bundled skills.
 */
export function allSkills(config, dataDir) {
  const seen = new Set()
  const out = []
  for (const skill of [...localSkills(config, dataDir), ...communitySkills(), ...bundledSkills()]) {
    if (seen.has(skill.id)) continue
    seen.add(skill.id)
    out.push(skill)
  }
  return out
}

/** What the settings page and the model both see, minus the bodies. */
export function skillCatalog(config, dataDir) {
  const disabled = new Set(Array.isArray(config?.skills?.disabled) ? config.skills.disabled : [])
  return allSkills(config, dataDir).map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    source: skill.source,
    path: skill.path ?? null,
    enabled: !disabled.has(skill.id),
  }))
}

/** Register the enabled skills, following the service if it appears later. */
export async function registerSkills(ctx, runtime) {
  let skills
  try {
    const config = await runtime.cfg()
    const disabled = new Set(Array.isArray(config?.skills?.disabled) ? config.skills.disabled : [])
    skills = allSkills(config, runtime.dataDir).filter((skill) => !disabled.has(skill.id))
  } catch {
    skills = bundledSkills()
  }
  const attach = (host) => {
    for (const skill of skills) {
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
