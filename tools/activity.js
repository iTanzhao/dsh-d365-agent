/**
 * `dv_activity` — create tasks / calls / appointments / emails and complete them.
 *
 * Activities are records with a polymorphic `regardingobjectid`; the Web API
 * requires the typed bind (`regardingobjectid_account@odata.bind`) or it treats
 * the key as an undeclared property. Completion is a statecode/statuscode PATCH
 * — Dataverse has no "complete activity" message.
 */
import { resolveEntitySet } from '../lib/entity-set.js'
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertRecordKey, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'create', 'complete']
const TYPES = { task: 'tasks', phonecall: 'phonecalls', appointment: 'appointments', email: 'emails' }
const COMPLETE_STATUS = { task: 5, phonecall: 4, appointment: 4, email: 3 }

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_activity',
    description:
      'Create and complete activities (task, phone call, appointment, email) and list them. '
      + 'Activities are records: the regarding link uses a typed bind, and completion is a state/status update. '
      + 'Needs `data.read` for list and `data.write` for create/complete. Confirms before every write.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        type: { type: 'string', enum: Object.keys(TYPES), description: 'For create: activity type.' },
        id: { type: 'string', description: 'For complete: activity GUID; for list: regarded record GUID (with entity).' },
        entity: { type: 'string', description: 'For list (with id) or create (regarding): table logical name.' },
        subject: { type: 'string', description: 'For create: subject line (defaults to a timestamped one).' },
        description: { type: 'string', description: 'For create: body text.' },
        start: { type: 'string', description: 'For appointment: ISO start (required).' },
        end: { type: 'string', description: 'For appointment: ISO end (required); for task/call: due date.' },
        statusCode: { type: 'integer', description: 'For complete: override the type default status code.' },
        state: { type: 'string', enum: ['open', 'closed'], description: 'For list: only open or closed activities.' },
        top: { type: 'integer', description: 'For list: rows to return (default 20, max 200).' },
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
      const signal = exec?.signal

      if (args.action === 'list') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'data.read')
        const top = Math.max(1, Math.min(Number(args.top ?? 20) || 20, 200))
        const filters = []
        if (args.state === 'open') filters.push('statecode eq 0')
        if (args.state === 'closed') filters.push('statecode eq 1')
        if (args.id) filters.push(`_regardingobjectid_value eq ${assertRecordKey(args.id)}`)
        const { value, truncated, nextLink } = await runtime.gateway.getAll(key, env, 'activitypointer', {
          query: {
            $orderby: 'createdon desc',
            $select: 'activityid,subject,activitytypecode,statecode,statuscode,createdon,_regardingobjectid_value',
            ...(filters.length ? { $filter: filters.join(' and ') } : {}),
          },
          maxRecords: top,
          signal,
          tool: 'dv_activity',
        })
        return textOut(
          `${value.length} 个活动${truncated ? '（已截断）' : ''}\n`
          + table(value, [
            { key: 'subject', label: '主题' },
            { key: 'activitytypecode', label: '类型' },
            { key: 'statecode', label: '状态' },
            { key: 'createdon', label: '创建时间' },
          ])
          + `${nextLink ? `\n下一页：${nextLink}` : ''}`,
        )
      }

      if (args.action === 'create') {
        if (!args.type) throw new DvError('create 需要 type。', { code: 'bad-args', hint: `可用：${Object.keys(TYPES).join(' / ')}。` })
        const set = TYPES[args.type]
        if (!set) throw new DvError(`未知活动类型：${args.type}`, { code: 'bad-args', hint: `可用：${Object.keys(TYPES).join(' / ')}。` })
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'data.write')

        const body = {
          subject: args.subject || `Agent: ${args.type} ${new Date().toISOString()}`,
        }
        if (args.description) body.description = String(args.description)
        if (args.entity && args.id) {
          const target = await resolveEntitySet(runtime, key, env, args.entity, { signal, tool: 'dv_activity' })
          body[`regardingobjectid_${assertEntityName(args.entity).toLowerCase()}@odata.bind`] = `/${target}(${assertRecordKey(args.id)})`
        }
        if (args.type === 'appointment') {
          if (!args.start || !args.end) {
            throw new DvError('appointment 需要 start 与 end。', { code: 'bad-args', hint: 'ISO 时间，例如 2026-12-05T10:00:00+08:00。' })
          }
          body.scheduledstart = String(args.start)
          body.scheduledend = String(args.end)
        } else if (args.end) {
          body.scheduledend = String(args.end)
        }
        if (args.type === 'email') body.directioncode = true

        const confirmed = await runtime.confirm(ctx, exec, {
          header: '新建活动',
          question: `在环境 ${key} 新建 ${args.type}：${body.subject}？`,
          detail: `环境: ${key}（${env.url}）\n`
            + (args.entity && args.id ? `关联: ${args.entity}(${args.id})\n` : '')
            + (args.type === 'appointment' ? `时间: ${args.start} → ${args.end}\n` : '')
            + (args.end && args.type !== 'appointment' ? `到期: ${args.end}\n` : '')
            + '活动会出现在时间线和"我的活动"里。',
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const response = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: set,
          body,
          headers: { Prefer: 'return=representation' },
          capability: 'data.write',
          signal,
          tool: 'dv_activity',
        })
        return textOut(`已创建 ${args.type}：activityid=${response.data?.activityid ?? '（平台未返回）'}\nsubject: ${body.subject}`)
      }

      // complete
      if (!args.id) throw new DvError('complete 需要 id。', { code: 'bad-args', hint: '活动记录的 activityid。' })
      const id = assertRecordKey(args.id)
      const probe = await runtime.gateway.request(key, env, {
        path: `activitypointers(${id})`,
        query: { $select: 'activitytypecode,subject,statecode' },
        capability: 'data.read',
        signal,
        tool: 'dv_activity',
      })
      const type = String(probe.data?.activitytypecode ?? '').toLowerCase()
      const set = TYPES[type]
      if (!set) {
        throw new DvError(`无法完成类型 ${reportType(probe.data)} 的活动。`, {
          code: 'bad-args',
          hint: 'dv_activity complete 只支持 task / phonecall / appointment；邮件请用 dv_state 或按需直接改状态。',
        })
      }
      const config = await runtime.cfg()
      assertCapability(config.policy, key, 'data.write')
      const statusCode = args.statusCode ?? COMPLETE_STATUS[type]
      const confirmed = await runtime.confirm(ctx, exec, {
        header: '完成活动',
        question: `完成 ${type}「${probe.data?.subject ?? id}」（statuscode=${statusCode}）？`,
        detail: `环境: ${key}（${env.url}）\n完成后写入历史，不能再回到打开状态。`,
        exec,
      })
      if (!confirmed) return textOut('已取消。')
      await runtime.gateway.request(key, env, {
        method: 'PATCH',
        path: `${set}(${id})`,
        body: { statecode: 1, statuscode: statusCode, actualend: new Date().toISOString() },
        capability: 'data.write',
        signal,
        tool: 'dv_activity',
      })
      return textOut(`已完成 ${type}：${id}`)
    },
  })
}

function reportType(row) {
  return row?.activitytypecode ?? '（未知）'
}
