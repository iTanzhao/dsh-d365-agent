/**
 * `dv_invoke` — the one escape hatch, and the only unclassified door.
 *
 * Every message is mapped to an operation class by name, and an unknown name
 * is refused rather than guessed. Write classes still show a confirmation with
 * the exact payload, because a message name alone (PublishAllXml, Merge,
 * SendEmail) does not tell the operator what it will do.
 */
import { classifyMessage } from '../lib/capabilities.js'
import { DvError } from '../lib/errors.js'
import { json } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const WRITE_CLASSES = new Set(['data.write', 'data.delete', 'data.access', 'security.write', 'solution.write'])

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_invoke',
    description:
      'Call one Dataverse message by name (WhoAmI, WinOpportunity, PublishAllXml, custom actions…). The message must be '
      + 'in the operation-class table — unknown names are refused. GET functions need `data.read`; POST actions need the '
      + 'mapped class. Bound actions need entity+id. Use this only when no dedicated tool fits (see architecture.md §5.4).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['message'],
      properties: {
        message: { type: 'string', description: 'Message name, e.g. WhoAmI / WinOpportunity / contoso_Approve.' },
        method: { type: 'string', enum: ['POST', 'GET'], description: 'POST for actions (default), GET for functions.' },
        entity: { type: 'string', description: 'Collection name for a bound message, e.g. accounts.' },
        id: { type: 'string', description: 'Record GUID for a bound message.' },
        parameters: { type: 'object', description: 'Request body (actions) or query parameters (functions).' },
        rationale: { type: 'string', description: 'Why this message is being invoked; recorded in the audit log.' },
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
      const message = String(args.message ?? '').trim()
      if (!message) throw new DvError('需要 message。', { code: 'bad-args' })
      const capability = classifyMessage(message)
      if (!capability) {
        throw new DvError(`消息未登记操作类：${message}`, {
          code: 'message-unclassified',
          hint: '该消息会影响什么权限无法从名字判断，网关默认拒绝。请改用专用工具；确需新增，须在代码中登记映射并走一次审核。',
        })
      }
      assertCapability(config.policy, key, capability)
      const method = String(args.method ?? 'POST').toUpperCase() === 'GET' ? 'GET' : 'POST'
      const parameters = args.parameters ?? {}
      const bound = Boolean(args.entity)
      if (bound && !args.id) throw new DvError('绑定消息需要 entity 与 id。', { code: 'bad-args' })
      if (bound && !/^[a-z][a-z0-9_]*$/i.test(args.entity)) throw new DvError(`entity 不合法：${args.entity}`, { code: 'bad-args' })

      if (method === 'POST' && WRITE_CLASSES.has(capability)) {
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `调用 ${message}`,
          question: `在 ${key} 调用 ${message}（${capability}）？`,
          detail: `环境：${key}（${env.url}）\n操作类：${capability}\n目标：${bound ? `${args.entity}(${args.id})` : '全局'}\n参数：${json(parameters, 2000)}\n理由：${args.rationale ?? '（未填写）'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
      }

      const path = bound
        ? `${args.entity}(${args.id})/Microsoft.Dynamics.CRM.${message}`
        : `Microsoft.Dynamics.CRM.${message}`
      const response = await runtime.gateway.request(key, env, {
        method,
        path,
        ...(method === 'POST' ? { body: parameters } : { query: Object.fromEntries(Object.entries(parameters).map(([param, value]) => [param, String(value).replace(/'/g, "''")])) }),
        capability,
        signal: exec?.signal,
        tool: 'dv_invoke',
      })
      const data = response.data
      return textOut(`HTTP ${response.status}（${message}，${capability}）\n${data === undefined ? response.text || '（无响应体）' : json(data)}`)
    },
  })
}
