/**
 * Shared runtime handed to every tool.
 *
 * Owns the data directory, the lazy-loaded config, the token cache, the
 * gateway and the audit log. Tools never construct their own clients, so there
 * is exactly one place where a Dataverse request can originate.
 */
import { DvError } from './errors.js'
import { askApproval } from './confirm.js'
import { Gateway } from './gateway.js'
import { AuditLog } from './audit.js'
import { resolveDataDir, loadConfig, saveConfig } from './config.js'

export class Runtime {
  /** @param inline - the plugin `config` block from cordis.patch.yml. */
  constructor(inline = {}) {
    this.inline = inline ?? {}
    this.dataDir = resolveDataDir(this.inline)
    this.fetch = globalThis.fetch
    this.tokenCache = new Map()
    /** In-flight token grants, keyed `${envKey}|${fingerprint}` (auth.js). */
    this.tokenInflight = new Map()
    this.audit = new AuditLog(this.dataDir)
    this.gateway = new Gateway(this)
    this._config = undefined
  }

  /** Current config (config.json merged into the shape the tools use). */
  async cfg() {
    if (!this._config) {
      this._config = (await loadConfig(this.dataDir, this.inline)).data
    }
    return this._config
  }

  /** Drop the cached config after a save (dv_env edits). */
  async reload() {
    this._config = undefined
    return this.cfg()
  }

  /** Replace config.json with a new copy, then reload. */
  async saveConfig(config) {
    await saveConfig(this.dataDir, config)
    return this.reload()
  }

  /**
   * Resolve the environment a tool call targets.
   * @param args - tool arguments; `environment` overrides the default.
   * @returns { key, env, config }.
   */
  async findEnv(args = {}) {
    const config = await this.cfg()
    const explicit = typeof args.environment === 'string' && args.environment.trim() !== ''
    const key = (explicit ? args.environment.trim() : String(config.defaultEnvironment ?? '').trim()).toLowerCase()
    if (!key) {
      throw new DvError('没有指定环境，也没有默认环境。', {
        code: 'environment-not-configured',
        hint: '先运行 dv_env list 查看已登记环境，或设置默认环境。',
      })
    }
    const env = config.environments[key]
    if (!env) {
      throw new DvError(`环境 ${key} 还没有登记。`, {
        code: 'environment-not-configured',
        hint: '用 dv_env save 登记环境，或从 dv_env list 里选一个已有的。',
      })
    }
    if (!env.url) {
      throw new DvError(`环境 ${key} 缺少 url。`, { code: 'environment-not-configured' })
    }
    return { key, env, config }
  }

  /** Tool-facing confirmation wrapper. */
  async confirm(ctx, exec, options) {
    return askApproval(ctx, exec, options)
  }
}

/** Uniform tool result: DSH renders `text`. */
export function textOut(text) {
  return { text }
}

/** Result shape for a tool that only reads. */
export function jsonOut(value) {
  return { text: JSON.stringify(value, null, 2) }
}

/** Truncate long strings in plan previews so the card stays readable. */
export function preview(value, limit = 1200) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > limit ? `${text.slice(0, limit)}…（共 ${text.length} 字符）` : text
}
