/**
 * The human confirmation card.
 *
 * A write is executed only after a person approves it on the question card.
 * The service is optional: headless runs, delegated sub-agents and sessions
 * with approvals disabled have none. When it is missing the tool raises
 * `approval-required` and nothing runs — there is no "proceed without asking"
 * fallback anywhere in this codebase.
 */
import { approvalRequired, DvError } from './errors.js'

const NO_SURFACE_CODES = new Set([
  'NO_PROVIDER',
  'ASK_ABORTED',
  'ASK_TIMED_OUT',
  'CALLER_NOT_LIVE',
  'DELEGATED_CALLER',
])

/** Resolve the host question service without assuming either access style. */
export function askSurfaceOf(ctx) {
  if (!ctx) return undefined
  try {
    const direct = ctx.userQuestions
    if (direct && typeof direct.ask === 'function') return direct
  } catch {
    // The service is not injected into this scope; try the getter below.
  }
  try {
    const viaGet = typeof ctx.get === 'function' ? ctx.get('userQuestions') : undefined
    if (viaGet && typeof viaGet.ask === 'function') return viaGet
  } catch {
    // No question service in this session.
  }
  return undefined
}

/** Ask one question through the host surface, translating host failures. */
export async function askUser(ctx, request) {
  const service = askSurfaceOf(ctx)
  if (!service) throw approvalRequired('当前会话没有可用的确认入口，写操作无法执行。')
  try {
    return await service.ask(request)
  } catch (error) {
    const code = String(error?.code ?? '')
    if (error?.name !== 'UserQuestionError' && !NO_SURFACE_CODES.has(code)) throw error
    throw approvalRequired('确认卡没有送达（会话已结束或审批被禁用）。')
  }
}

/**
 * Show one approve/cancel card and return whether the person approved.
 * @param ctx - tool context carrying `userQuestions`.
 * @param exec - the tool execution ({ agent, callId, signal }).
 * @param options - { header, question, detail, approve, cancel }.
 */
export async function askApproval(ctx, exec, options) {
  if (!askSurfaceOf(ctx)) {
    throw approvalRequired('当前会话没有可用的确认入口，写操作无法执行。')
  }
  if (!exec?.agent) {
    throw new DvError('写操作必须在交互会话里执行。', {
      code: 'interactive-required',
      hint: '请让发起请求的用户在有界面的会话里确认。',
    })
  }
  const approve = options.approve ?? '批准执行'
  const cancel = options.cancel ?? '取消'
  const answer = await askUser(ctx, {
    questions: [{
      id: 'confirm',
      header: options.header,
      question: options.question,
      ...(options.detail ? { detail: options.detail } : {}),
      options: [
        { label: approve, description: '按上面显示的计划执行（执行时还会再校验一次计划与环境）。' },
        { label: cancel, description: '什么都不做，计划保持未执行。' },
      ],
    }],
    agent: exec.agent,
    ...(exec.signal ? { signal: exec.signal } : {}),
    wait: { callId: exec.callId },
  })
  const chosen = answer?.answers?.find((item) => item.id === 'confirm')?.selected?.[0]
  return chosen === approve
}
