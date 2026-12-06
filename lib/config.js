/**
 * Files this plugin owns.
 *
 * <dataDir>/config.json     environment registry + capability policy
 * <dataDir>/secrets.json    client secrets (0600, never in config.json)
 * <dataDir>/plans/*.json    pending / completed confirmation plans
 * <dataDir>/audit/*.jsonl   one JSON line per tool call
 * <dataDir>/artifacts/      exports, imported files, generated reports
 */
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Resolve the data directory.
 *
 * Order: plugin config → D365_AGENT_HOME → `<DSH_PROFILE_DIR>/d365-agent`
 * (only when that folder already holds data, so an existing default is not
 * silently abandoned) → `~/.d365-agent`.
 */
export function resolveDataDir(inline = {}) {
  if (inline.dataDir) return inline.dataDir
  if (process.env.D365_AGENT_HOME) return process.env.D365_AGENT_HOME
  const profileDir = process.env.DSH_PROFILE_DIR
  if (profileDir) {
    const inProfile = join(profileDir, 'd365-agent')
    if (existsSync(join(inProfile, 'config.json')) || existsSync(join(inProfile, 'secrets.json'))) {
      return inProfile
    }
  }
  return join(homedir(), '.d365-agent')
}

/** Every path the plugin writes below `<dataDir>`. */
export function pathsOf(dataDir) {
  return {
    dataDir,
    configFile: join(dataDir, 'config.json'),
    secretsFile: join(dataDir, 'secrets.json'),
    plansDir: join(dataDir, 'plans'),
    auditDir: join(dataDir, 'audit'),
    artifactsDir: join(dataDir, 'artifacts'),
  }
}

/** Create the directory layout once. */
export async function ensureDataDirs(dataDir) {
  const paths = pathsOf(dataDir)
  await Promise.all([
    mkdir(dataDir, { recursive: true }),
    mkdir(paths.plansDir, { recursive: true }),
    mkdir(paths.auditDir, { recursive: true }),
    mkdir(paths.artifactsDir, { recursive: true }),
  ])
  return paths
}

/**
 * Read a JSON file; `undefined` when it does not exist (a missing file is the
 * normal first-run state, not an error).
 * @param file - absolute path.
 */
export async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined
    throw error
  }
}

/** Write JSON atomically (temp file in the same directory, then rename). */
export async function writeJsonAtomic(file, value, mode = 0o600) {
  const temp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode })
  await chmod(temp, mode).catch(() => {})
  await rename(temp, file)
}

/** Lowercase a map's keys so `Dev` and `dev` cannot become two environments. */
function lowerKeys(map) {
  const out = {}
  for (const [key, value] of Object.entries(map ?? {})) out[String(key).toLowerCase()] = value
  return out
}

function normalizeConfig(data = {}) {
  return {
    defaultEnvironment: typeof data.defaultEnvironment === 'string' ? data.defaultEnvironment.trim().toLowerCase() : '',
    environments: lowerKeys(data.environments),
    policy: {
      environments: lowerKeys(data.policy?.environments),
    },
    // Which skills the model is offered: everything bundled/local minus the
    // disabled ids, plus local Markdown files added from the settings page.
    // Local settings, not a capability gate — see lib/skill.js.
    skills: {
      disabled: Array.isArray(data.skills?.disabled) ? data.skills.disabled : [],
      added: Array.isArray(data.skills?.added) ? data.skills.added : [],
    },
  }
}

/**
 * Load `config.json`, seeding it from the plugin config block on first run.
 * @param dataDir - resolved data directory.
 * @param inline - the `config` block from cordis.patch.yml.
 */
export async function loadConfig(dataDir, inline = {}) {
  const paths = await ensureDataDirs(dataDir)
  let data = await readJson(paths.configFile)
  if (!data) {
    data = normalizeConfig({
      defaultEnvironment: inline.defaultEnvironment ?? '',
      environments: inline.environments ?? {},
      policy: { environments: {} },
    })
    await writeJsonAtomic(paths.configFile, data)
  }
  return { data: normalizeConfig(data), path: paths.configFile, paths }
}

/**
 * Serialize whole-file config writes.
 *
 * Every mutation (environment save, policy toggle, skill toggle, environment
 * removal) reads config.json, edits it, and writes the whole file back. Without
 * a lock, two of those interleave and the later write drops the earlier
 * change. The lock is a lockfile next to config.json; a lock older than 10s is
 * treated as stale (the writer crashed) and broken.
 */
async function withFileLock(lockFile, fn) {
  const deadline = Date.now() + 5_000
  let handle
  for (;;) {
    try {
      handle = await open(lockFile, 'wx')
      break
    } catch (error) {
      if (error?.code !== 'EEXIST' && error?.code !== 'EPERM') throw error
      if (error?.code === 'EPERM') {
        await new Promise((resolve) => setTimeout(resolve, 25))
        if (Date.now() > deadline) throw error
        continue
      }
      const age = await lockAge(lockFile)
      if (age !== undefined && age > 10_000) {
        await unlink(lockFile).catch(() => {})
        continue
      }
      if (Date.now() > deadline) {
        throw new Error('config 正在被另一个保存操作占用，请稍后重试。')
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  try {
    return await fn()
  } finally {
    await handle.close().catch(() => {})
    await unlink(lockFile).catch(() => {})
  }
}

export async function withConfigLock(dataDir, fn) {
  return withFileLock(`${pathsOf(dataDir).configFile}.lock`, fn)
}

export async function withSecretsLock(dataDir, fn) {
  return withFileLock(`${pathsOf(dataDir).secretsFile}.lock`, fn)
}

async function lockAge(lockFile) {
  try {
    const info = await stat(lockFile)
    return Date.now() - info.mtimeMs
  } catch {
    return undefined
  }
}

/** Persist the whole environment file (atomic, 0600, serialized by a lockfile). */
export async function saveConfig(dataDir, data) {
  const paths = pathsOf(dataDir)
  await ensureDataDirs(dataDir)
  const normalized = normalizeConfig(data)
  await withConfigLock(dataDir, () => writeJsonAtomic(paths.configFile, normalized))
  return normalized
}

/**
 * Read-modify-write a config field under the lock.
 *
 * Callers must not do `const config = await runtime.cfg(); config.x = …;
 * saveConfig(config)` for anything that changes grants: the snapshot they read
 * may already be stale, and saving it back would restore a permission someone
 * else just revoked. This helper re-reads inside the lock and hands the fresh
 * config to `mutate`, which changes only the fields it owns.
 *
 * @param dataDir - data directory.
 * @param inline - inline config overrides (D365_AGENT_*), used for the merge.
 * @param mutate - receives a deep copy of the fresh config; return value is
 *                 ignored, changes are whatever it left on the object.
 * @returns the saved, normalized config.
 */
export async function updateConfig(dataDir, inline, mutate) {
  const paths = pathsOf(dataDir)
  await ensureDataDirs(dataDir)
  return withConfigLock(dataDir, async () => {
    const current = (await loadConfig(dataDir, inline)).data
    const next = structuredClone(current)
    await mutate(next)
    const normalized = normalizeConfig(next)
    await writeJsonAtomic(paths.configFile, normalized)
    return normalized
  })
}

/** Read the secret file; `{}` when absent. */
export async function readSecrets(dataDir) {
  return (await readJson(pathsOf(dataDir).secretsFile)) ?? {}
}

/**
 * Remove one environment's secrets from `secrets.json` (0600).
 *
 * Used when an environment is deleted from the settings page: leaving a
 * client secret behind for an environment that no longer exists is a leak
 * with no owner. Matching is case-insensitive because environment keys are.
 * @param dataDir - data directory.
 * @param envKey - environment key.
 */
export async function removeEnvironmentSecrets(dataDir, envKey) {
  await ensureDataDirs(dataDir)
  return withSecretsLock(dataDir, async () => {
    const paths = pathsOf(dataDir)
    const secrets = await readSecrets(dataDir)
    const environments = secrets?.environments
    if (!environments) return false
    const lower = String(envKey).toLowerCase()
    let changed = false
    for (const key of Object.keys(environments)) {
      if (key.toLowerCase() === lower) {
        delete environments[key]
        changed = true
      }
    }
    if (changed) await writeJsonAtomic(paths.secretsFile, secrets)
    return changed
  })
}

/**
 * Merge one environment's secret values into `secrets.json` (0600).
 * @param dataDir - data directory.
 * @param envKey - environment key.
 * @param values - { clientSecret?, tenantId?, clientId? }; `null` clears a value.
 */
export async function saveEnvironmentSecrets(dataDir, envKey, values) {
  await ensureDataDirs(dataDir)
  const lower = String(envKey).toLowerCase()
  return withSecretsLock(dataDir, async () => {
    const paths = pathsOf(dataDir)
    const secrets = await readSecrets(dataDir)
    secrets.environments ??= {}
    // Merge any existing case-variant entries under the canonical lower-case key.
    const target = {}
    for (const key of Object.keys(secrets.environments)) {
      if (key.toLowerCase() === lower) {
        Object.assign(target, secrets.environments[key] ?? {})
        if (key !== lower) delete secrets.environments[key]
      }
    }
    for (const [key, value] of Object.entries(values ?? {})) {
      if (value === null || value === undefined || value === '') delete target[key]
      else target[key] = String(value)
    }
    if (Object.keys(target).length === 0) delete secrets.environments[lower]
    else secrets.environments[lower] = target
    await writeJsonAtomic(paths.secretsFile, secrets)
  })
}
