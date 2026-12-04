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
   * @param options - { code, hint, permission, cause }.
   */
  constructor(message, { code = 'domain-error', hint, permission, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'DvError'
    this.code = code
    this.hint = hint
    this.permission = permission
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
    hint: '在「D365 工具箱」的环境配置里，为该环境勾选这个操作类后再执行。',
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
