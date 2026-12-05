/**
 * Errors the tools raise in shapes the model can act on.
 *
 * `code` is a stable machine token (`permission-denied`, `approval-required`,
 * `plan-expired`, ...); `hint` is one sentence naming the fix; `permission`
 * names the environment and capability the person has to grant.
 */
export class DvError extends Error {
  /**
   * @param message - what failed, in the caller's terms.
   * @param options - { code, hint, permission, cause, detail }.
   */
  constructor(message, { code = 'domain-error', hint, permission, cause, detail } = {}) {
    // The model only ever sees `message` in the tool result, so fold the hint
    // in: an actionable error is "what failed" plus "what to do next".
    super(hint ? `${message}\n提示：${hint}` : message, cause === undefined ? undefined : { cause })
    this.name = 'DvError'
    this.code = code
    this.hint = hint
    this.permission = permission
    // Full server payload (or another long explanation). Kept off `message` so
    // the visible error stays short; dv_diag / detail:"full" can print it.
    this.detail = typeof detail === 'string' ? detail : undefined
  }
}

/**
 * The person-facing error shape the host renders. Kept here so every tool
 * reports a permission refusal the same way.
 * @param message - the refusal sentence.
 * @param permission - { environment, capability }.
 */
export function permissionDenied(message, permission) {
  return new DvError(message, {
    code: 'permission-denied',
    permission,
    hint: '在该插件「D365 Agent」的环境配置页，为这个环境勾选这个操作类后再执行。',
  })
}

/** No confirmation card is reachable (headless run, disabled approvals). */
export function approvalRequired(message) {
  return new DvError(message, {
    code: 'approval-required',
    hint: '这个操作需要人在确认卡上批准；当前会话没有可用的确认入口，请在有界面的会话里重试。',
  })
}

/** A plan id that does not exist, expired, or whose payload changed. */
export function planError(message, hint) {
  return new DvError(message, { code: 'plan-invalid', hint })
}
