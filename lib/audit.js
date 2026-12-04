/**
 * Per-call JSONL audit trail.
 *
 * One line per Dataverse request and per plan execution: time, environment,
 * capability, method, path, status, duration, and the acting identity
 * (application credentials, as decided in the design). Writes are best-effort:
 * a full disk must not turn a read into an error.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

export class AuditLog {
  /** @param dataDir - resolved data directory. */
  constructor(dataDir) {
    this.dir = join(dataDir, 'audit')
    this.ready = undefined
  }

  /**
   * Append one event.
   * @param entry - { env, tool, capability, method, path, status, ms, plan? }.
   */
  async record(entry) {
    try {
      this.ready ??= mkdir(this.dir, { recursive: true })
      await this.ready
      const day = new Date().toISOString().slice(0, 10)
      const line = JSON.stringify({ ts: new Date().toISOString(), ...entry })
      await appendFile(join(this.dir, `${day}.jsonl`), `${line}\n`, 'utf8')
    } catch {
      // Auditing is diagnostic, never a gate.
    }
  }
}
