/**
 * `dv_state` — business state transitions.
 *
 * Winning an opportunity, closing a quote and closing an incident are messages
 * that carry a close record with mandatory attributes; a bare statecode update
 * would skip them and leave the pipeline inconsistent. Each action here sends
 * the real message, behind the same confirmation card as any other write.
 */
import { DvError } from '../lib/errors.js'
import { assertRecordKey } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['win', 'lose', 'close-quote', 'close-order', 'close-incident', 'reopen-incident']

function defaultSubject(action) {
  return `Agent: ${action} ${new Date().toISOString()}`
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_state',
    description:
      'Move a business record through its lifecycle: win/lose an opportunity, close a quote, order or incident, '
      + 'or reopen an incident. Uses the real Dataverse messages so required close records are created. '
      + 'Needs `data.write` and always confirms first.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'id'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'Which transition.' },
        id: { type: 'string', description: 'Record GUID (opportunity / quote / salesorder / incident).' },
        subject: { type: 'string', description: 'Close record subject (optional).' },
        statusCode: { type: 'integer', description: 'For close-incident: target status code; for reopen-incident: default 1.' },
        description: { type: 'string', description: 'Close record description (optional).' },
        environment: { type: 'string', description: 'Environment key; the default is used when omitted.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: { type: 'string' } },
      },
      render(_args, value) {
        return [{ type: 'text', text: value?.text ?? '' }]
      },
    },
    async execute(args, exec) {
      const { key, env } = await runtime.findEnv(args)
      const config = await runtime.cfg()
      assertCapability(config.policy, key, 'data.write')
      const id = assertRecordKey(args.id)

      if (args.action === 'reopen-incident') {
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '重开事件',
          question: `把事件 ${id} 重新打开（statuscode=${args.statusCode ?? 1}）？`,
          detail: `环境: ${key}（${env.url}）`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `incidents(${id})`,
          body: { statecode: 0, statuscode: args.statusCode ?? 1 },
          capability: 'data.write',
          signal: exec?.signal,
          tool: 'dv_state',
        })
        return textOut(`已重开事件 ${id}。`)
      }

      const bind = { win: ['opportunities', 'opportunityid'], lose: ['opportunities', 'opportunityid'], 'close-quote': ['quotes', 'quoteid'], 'close-order': ['salesorders', 'salesorderid'], 'close-incident': ['incidents', 'incidentid'] }[args.action]
      if (!bind) throw new DvError(`未知 action：${args.action}`, { code: 'bad-action', hint: `可用：${ACTIONS.join(', ')}。` })
      const [set, idField] = bind
      const closeRecord = { subject: args.subject || defaultSubject(args.action) }
      if (args.description) closeRecord.description = String(args.description)
      closeRecord[`${idField}@odata.bind`] = `/${set}(${id})`

      const confirmed = await runtime.confirm(ctx, exec, {
        header: `状态流转：${args.action}`,
        question: `对 ${set}(${id}) 执行 ${args.action}？`,
        detail: `环境: ${key}（${env.url}）\n关闭记录: ${closeRecord.subject}`,
        exec,
      })
      if (!confirmed) return textOut('已取消。')

      if (args.action === 'win' || args.action === 'lose') {
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: args.action === 'win' ? 'WinOpportunity' : 'LoseOpportunity',
          body: { OpportunityClose: closeRecord, Status: args.action === 'win' ? 3 : 4 },
          capability: 'data.write',
          signal: exec?.signal,
          tool: 'dv_state',
        })
        return textOut(`已${args.action === 'win' ? '赢单' : '输单'}：opportunities(${id})。`)
      }

      if (args.action === 'close-quote' || args.action === 'close-order') {
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: args.action === 'close-quote' ? 'CloseQuote' : 'CloseOrder',
          body: args.action === 'close-quote'
            ? { QuoteClose: closeRecord }
            : { OrderClose: closeRecord },
          capability: 'data.write',
          signal: exec?.signal,
          tool: 'dv_state',
        })
        return textOut(`已关闭：${set}(${id})。`)
      }

      if (args.action === 'close-incident') {
        if (args.statusCode === undefined) {
          throw new DvError('close-incident 需要 statusCode（目标状态码）。', { code: 'bad-args', hint: '例如 5 = 已解决。' })
        }
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'CloseIncident',
          body: { IncidentResolution: closeRecord, Status: args.statusCode },
          capability: 'data.write',
          signal: exec?.signal,
          tool: 'dv_state',
        })
        return textOut(`已关闭事件：incidents(${id})，statuscode=${args.statusCode}。`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}
