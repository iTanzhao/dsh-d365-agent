/**
 * `dv_diag` — why did the automation do nothing?
 *
 * Two sources answer D365 "it didn't run" questions:
 *   - `plugintracelog`: what a plug-in or classic workflow actually executed,
 *     its message block and the exception text. Requires org-level tracing.
 *   - `asyncoperations`: failed jobs (see dv_job) — summarized here so one call
 *     gives the shape of the problem instead of a wall of records.
 *
 * Read-only, `ops.read`. Like dv_job it refuses to pretend: when tracing is off
 * it says so and tells where the switch lives, instead of returning "no results".
 */
import { assertRecordKey, firstLine, kv, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'
import { TYPES, label } from './job.js'

const MODES = { 0: '同步', 1: '异步' }
const TRACE_SETTING = { 0: '关闭', 1: '仅异常', 2: '全部' }

function sinceIso(hours) {
  return new Date(Date.now() - hours * 3600_000).toISOString()
}

function where(value, operator, field) {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  if (/'/.test(text)) throw new DvError(`${field} 不能包含单引号`, { code: 'bad-filter', hint: '去掉引号或用 contains 的片段值。' })
  return `${field} ${operator} '${text}'`
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_diag',
    description:
      'Diagnose D365 automation that did not run: list/read plug-in trace logs (exception text, message block, duration) '
      + 'and summarize failed async jobs by type. Read-only (`ops.read`). If tracing is off, says how to turn it on.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: [],
      properties: {
        action: {
          type: 'string',
          enum: ['trace', 'detail', 'summary'],
          description: 'trace = list plug-in trace logs (default); detail = one log; summary = failed jobs + trace setting.',
        },
        id: { type: 'string', description: 'For detail: plugintracelogid (GUID).' },
        entity: { type: 'string', description: 'For trace: primary entity logical name, e.g. account.' },
        message: { type: 'string', description: 'For trace: platform message, e.g. Create / Update / Delete.' },
        type: { type: 'string', description: 'For trace: plug-in type name fragment (contains match).' },
        correlationId: { type: 'string', description: 'For trace: filter one request by its correlation id.' },
        hours: { type: 'number', description: 'Look-back window in hours (default 6 for trace, 24 for summary; max 168).' },
        top: { type: 'integer', description: 'For trace: rows to return (1-200, default 20).' },
        read_page: { type: 'string', description: 'For trace: continue from the next-page link a previous call returned (do not edit it).' },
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
      assertCapability(config.policy, key, 'ops.read')
      const action = String(args.action ?? 'trace')

      if (action === 'trace' && args.read_page) {
        const page = await runtime.gateway.getPage(key, env, args.read_page, {
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_diag',
        })
        const logs = page.value
        return textOut([
          `环境 ${key}：本页 ${logs.length} 条插件跟踪`,
          table(logs.map((log) => ({
            id: log.plugintracelogid,
            time: log.createdon,
            type: firstLine(log.typename, 40),
            message: log.messagename,
            entity: log.primaryentity,
            mode: MODES[log.mode] ?? log.mode,
            ms: log.performanceexecutionduration,
            exception: log.exceptiondetails ? firstLine(log.exceptiondetails, 60) : '',
          })), [
            { key: 'time', label: '时间' },
            { key: 'type', label: '类型' },
            { key: 'message', label: '消息' },
            { key: 'entity', label: '实体' },
            { key: 'mode', label: '方式' },
            { key: 'ms', label: '耗时ms' },
            { key: 'exception', label: '异常' },
          ]),
          page.nextLink ? `\n下一页 read_page: ${page.nextLink}` : '\n这是最后一页。',
        ].join('\n'))
      }

      if (action === 'trace') {
        const hours = Math.min(Math.max(Number(args.hours ?? 6) || 6, 0.1), 168)
        const top = Math.min(Math.max(Number(args.top ?? 20) || 20, 1), 200)
        const filters = [`createdon ge ${sinceIso(hours)}`]
        for (const [value, operator, field] of [
          [args.entity, 'eq', 'primaryentity'],
          [args.message, 'eq', 'messagename'],
          [args.correlationId, 'eq', 'correlationid'],
        ]) {
          const clause = where(value, operator, field)
          if (clause) filters.push(clause)
        }
        const typeText = String(args.type ?? '').trim()
        if (typeText) {
          if (/'/.test(typeText)) throw new DvError('type 不能包含单引号', { code: 'bad-filter' })
          filters.push(`contains(typename,'${typeText}')`)
        }
        const response = await runtime.gateway.request(key, env, {
          path: 'plugintracelogs',
          query: {
            $select: 'plugintracelogid,typename,messagename,primaryentity,mode,createdon,performanceexecutionduration,exceptiondetails,correlationid',
            $filter: filters.join(' and '),
            $orderby: 'createdon desc',
            $top: top,
          },
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_diag',
        })
        const logs = response.data?.value ?? []
        if (logs.length === 0) {
          const setting = await traceSetting(runtime, key, env, exec)
          return textOut([
            `环境 ${key}：最近 ${hours} 小时没有匹配的插件跟踪记录。`,
            `组织跟踪设置：${TRACE_SETTING[setting] ?? setting ?? '未知'}`,
            setting === 0
              ? '跟踪是关闭的——没有记录不代表没执行。到「设置 → 系统设置 → 自定义 → 启用插件和自定义工作流活动的跟踪」改成「仅异常」或「全部」，再复现一次。'
              : setting === 1
                ? '跟踪只记录异常：成功执行不会留下记录，失败一定有。'
                : '',
            '也可以先用 dv_job list state=failed 看异步作业有没有报错。',
          ].filter(Boolean).join('\n'))
        }
        return textOut([
          `环境 ${key}：最近 ${hours} 小时内 ${logs.length} 条插件跟踪（按时间倒序）`,
          table(logs.map((log) => ({
            id: log.plugintracelogid,
            time: log.createdon,
            type: firstLine(log.typename, 40),
            message: log.messagename,
            entity: log.primaryentity,
            mode: MODES[log.mode] ?? log.mode,
            ms: log.performanceexecutionduration,
            exception: log.exceptiondetails ? firstLine(log.exceptiondetails, 60) : '',
          })), [
            { key: 'time', label: '时间' },
            { key: 'type', label: '类型' },
            { key: 'message', label: '消息' },
            { key: 'entity', label: '实体' },
            { key: 'mode', label: '方式' },
            { key: 'ms', label: '耗时ms' },
            { key: 'exception', label: '异常' },
          ]),
          '\n用 dv_diag action=detail id=<id> 看完整异常与消息块。',
        ].join('\n'))
      }

      if (action === 'detail') {
        const id = assertRecordKey(args.id)
        const response = await runtime.gateway.request(key, env, {
          path: `plugintracelogs(${id})`,
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_diag',
        })
        const log = response.data ?? {}
        return textOut([
          `插件跟踪 ${id}`,
          kv({
            类型: log.typename,
            消息: log.messagename,
            实体: log.primaryentity,
            模式: MODES[log.mode] ?? log.mode,
            创建: log.createdon,
            '耗时ms': log.performanceexecutionduration,
            深度: log.depth,
            关联id: log.correlationid,
          }),
          log.exceptiondetails ? `\n异常：\n${firstLine(log.exceptiondetails, 4000)}` : '',
          log.messageblock ? `\n消息块：\n${firstLine(log.messageblock, 4000)}` : '',
          log.configuration ? `\n配置（unsecure）：\n${firstLine(log.configuration, 2000)}` : '',
          log.secureconfiguration ? `\n配置（secure）：\n${firstLine(log.secureconfiguration, 2000)}` : '',
        ].filter(Boolean).join('\n'))
      }

      if (action === 'summary') {
        const hours = Math.min(Math.max(Number(args.hours ?? 24) || 24, 0.1), 168)
        const response = await runtime.gateway.request(key, env, {
          path: 'asyncoperations',
          query: {
            $select: 'asyncoperationid,name,operationtype,messagename,statecode,statuscode,createdon,friendlymessage,errorcode',
            $filter: `statecode eq 3 and statuscode eq 31 and createdon ge ${sinceIso(hours)}`,
            $orderby: 'createdon desc',
            $top: 200,
          },
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_diag',
        })
        const jobs = response.data?.value ?? []
        const byType = new Map()
        for (const job of jobs) {
          const name = label(TYPES, job.operationtype)
          byType.set(name, (byType.get(name) ?? 0) + 1)
        }
        const messages = new Map()
        for (const job of jobs) {
          const text = firstLine(job.friendlymessage ?? '（无消息）', 140)
          messages.set(text, (messages.get(text) ?? 0) + 1)
        }
        const setting = await traceSetting(runtime, key, env, exec)
        return textOut([
          `环境 ${key}：诊断摘要（最近 ${hours} 小时）`,
          kv({
            插件跟踪: TRACE_SETTING[setting] ?? `${setting ?? '未知'}`,
            失败系统作业: `${jobs.length}${jobs.length >= 200 ? '+（截断，只看前 200）' : ''}`,
          }),
          byType.size > 0 ? '\n按类型：' : '',
          ...[...byType.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => `- ${name}：${count}`),
          messages.size > 0 ? '\n最常见的失败消息：' : '',
          ...[...messages.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([text, count]) => `- ×${count} ${text}`),
          jobs.length > 0 ? '\n用 dv_job list state=failed 逐条看，或 dv_job get id=… 看完整报错；插件异常再配合 dv_diag action=trace。' : '',
          setting === 0 ? '\n注意：跟踪关闭时，插件错误只会出现在 dv_job 或用户错误弹窗里。' : '',
        ].filter(Boolean).join('\n'))
      }

      throw new DvError(`未知 action：${action}`, { code: 'bad-action', hint: '可用：trace, detail, summary。' })
    },
  })
}

async function traceSetting(runtime, key, env, exec) {
  try {
    const response = await runtime.gateway.request(key, env, {
      path: 'organizations',
      query: { $top: 1 },
      capability: 'ops.read',
      signal: exec?.signal,
      tool: 'dv_diag',
    })
    return response.data?.value?.[0]?.plugintracelogsetting
  } catch {
    return undefined
  }
}
