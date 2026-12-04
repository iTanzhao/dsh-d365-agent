/**
 * `dv_job` — async jobs (asyncoperations), the place failures accumulate.
 *
 * A D365 admin looks at "System Jobs" when something did not happen: a
 * workflow never ran, an import half finished, a bulk delete is stuck. The
 * Web API exposes exactly that table. Reads are `ops.read`; cancelling a job is
 * a state transition (`statecode 3 / statuscode 32`) behind a confirmation,
 * because it is only safe on jobs you no longer want to finish.
 *
 * `message` / `friendlymessage` are read-only and carry the failure text; a
 * failed job is not "retried" through this table — the source (workflow, plugin
 * message, import) has to be triggered again, so the tool says that instead of
 * pretending a retry action exists.
 */
import { assertRecordKey, firstLine, kv, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'

export const STATES = { 0: '就绪', 1: '已挂起', 2: '执行中', 3: '已完成' }
export const STATUSES = {
  0: '等待资源',
  10: '等待',
  20: '执行中',
  21: '暂停中',
  22: '取消中',
  30: '成功',
  31: '失败',
  32: '已取消',
}
export const TYPES = {
  1: '系统事件', 2: '群发邮件', 3: '导入解析', 4: '转换解析', 5: '导入', 6: '活动传播',
  7: '重复检测规则发布', 8: '批量重复检测', 10: '工作流', 11: '快速市场活动',
  13: '批量删除', 14: '删除服务', 15: '索引管理', 18: '组织存储大小', 45: '解决方案更新',
  50: '出站活动', 51: '入站邮件处理', 52: '邮箱测试访问', 54: '异步请求执行',
  57: '汇总字段计算', 58: '汇总字段批量计算', 71: '清理解决方案组件',
  75: 'Flow 通知', 93: '导入解决方案元数据', 202: '导出解决方案', 203: '导入解决方案',
  204: '发布全部自定义项', 208: '卸载解决方案', 211: '暂存与升级',
}

const STATE_FILTERS = {
  failed: 'statecode eq 3 and statuscode eq 31',
  succeeded: 'statecode eq 3 and statuscode eq 30',
  canceled: 'statecode eq 3 and statuscode eq 32',
  completed: 'statecode eq 3',
  running: 'statecode eq 2 and statuscode eq 20',
  waiting: '(statuscode eq 10 or statecode eq 0)',
}

export function label(map, value) {
  const text = map[value]
  return text ? `${value} ${text}` : String(value ?? '')
}

function describeJob(job) {
  return {
    id: job.asyncoperationid,
    name: job.name,
    state: `${label(STATES, job.statecode)} / ${label(STATUSES, job.statuscode)}`,
    type: label(TYPES, job.operationtype),
    message: firstLine(job.friendlymessage ?? job.message, 120),
    created: job.createdon,
    error: job.errorcode,
  }
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_job',
    description:
      'Inspect Dataverse system jobs (asyncoperations): list by state/type, read one job with its error text, or cancel '
      + 'a waiting/running job. Reads need `ops.read`; cancel needs `ops.write` and a confirmation. There is no "retry" '
      + 'action on this table: a failed workflow/import/plugin has to be triggered again at its source.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'cancel'], description: 'What to do.' },
        id: { type: 'string', description: 'For get/cancel: asyncoperationid (GUID).' },
        state: {
          type: 'string',
          enum: ['all', 'failed', 'succeeded', 'canceled', 'completed', 'running', 'waiting'],
          description: 'For list: state filter (default failed — that is what people look for).',
        },
        type: { type: 'integer', description: 'For list: operationtype, e.g. 10 workspace workflows, 13 bulk delete, 203 import solution.' },
        top: { type: 'integer', description: 'For list: rows to return (1-200, default 20).' },
        read_page: { type: 'string', description: 'For list: continue from the next-page link a previous call returned (do not edit it).' },
        rationale: { type: 'string', description: 'For cancel: why the job is being abandoned; recorded in the audit log.' },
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
      const action = String(args.action ?? 'list')
      const config = await runtime.cfg()

      if (action === 'list' && exec?.readPage) {
        assertCapability(config.policy, key, 'ops.read')
        const page = await runtime.gateway.getPage(key, env, exec.readPage, {
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_job',
        })
        const jobs = page.value.map(describeJob)
        return textOut([
          `环境 ${key}：本页 ${jobs.length} 个系统作业`,
          table(jobs, [
            { key: 'id', label: '作业 id' },
            { key: 'type', label: '类型' },
            { key: 'state', label: '状态' },
            { key: 'name', label: '名称' },
            { key: 'message', label: '消息' },
          ]),
          page.nextLink ? `\n下一页 read_page: ${page.nextLink}` : '\n这是最后一页。',
        ].join('\n'))
      }

      if (action === 'list') {
        assertCapability(config.policy, key, 'ops.read')
        const top = Math.min(Math.max(Number(args.top ?? 20) || 20, 1), 200)
        const filters = []
        const state = STATE_FILTERS[String(args.state ?? 'failed')]
        if (state) filters.push(state)
        if (Number.isInteger(args.type)) filters.push(`operationtype eq ${args.type}`)
        const query = {
          $select: 'asyncoperationid,name,messagename,operationtype,statecode,statuscode,createdon,completedon,errorcode,friendlymessage,message,retrycount',
          $orderby: 'createdon desc',
          $top: top,
        }
        // `state: all` means "no filter" — pass no key at all, never undefined.
        if (filters.length > 0) query.$filter = filters.join(' and ')
        const response = await runtime.gateway.request(key, env, {
          path: 'asyncoperations',
          query,
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_job',
        })
        const jobs = (response.data?.value ?? []).map(describeJob)
        if (jobs.length === 0) return textOut(`环境 ${key}：没有匹配的系统作业（state=${args.state ?? 'failed'}）。`)
        return textOut([
          `环境 ${key}：${jobs.length} 个系统作业（按创建时间倒序）`,
          table(jobs, [
            { key: 'id', label: '作业 id' },
            { key: 'type', label: '类型' },
            { key: 'state', label: '状态' },
            { key: 'name', label: '名称' },
            { key: 'message', label: '消息' },
          ]),
          '\n用 dv_job action=get id=<作业 id> 看完整报错；cancel 只能用于还没产生副作用的等待/执行中作业。',
        ].join('\n'))
      }

      if (action === 'get') {
        assertCapability(config.policy, key, 'ops.read')
        const id = assertRecordKey(args.id)
        const response = await runtime.gateway.request(key, env, {
          path: `asyncoperations(${id})`,
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_job',
        })
        const job = response.data ?? {}
        return textOut([
          `系统作业 ${id}`,
          kv({
            名称: job.name,
            类型: label(TYPES, job.operationtype),
            状态: `${label(STATES, job.statecode)} / ${label(STATUSES, job.statuscode)}`,
            消息名: job.messagename,
            目标: job._regardingobjectid_value ?? job.primaryentitytype,
            创建: job.createdon,
            开始: job.startedon,
            完成: job.completedon,
            错误码: job.errorcode,
            重试次数: job.retrycount,
            关联id: job.correlationid,
          }),
          job.friendlymessage ? `\n友好消息：\n${firstLine(job.friendlymessage, 2000)}` : '',
          job.message ? `\n原始消息：\n${firstLine(job.message, 2000)}` : '',
          job.statecode === 3 && job.statuscode === 31
            ? '\n这个作业已失败且不会自己重试：修复根因后，在来源处重新触发（工作流重新激活/导入重跑/消息重发）。'
            : '',
        ].filter(Boolean).join('\n'))
      }

      if (action === 'cancel') {
        assertCapability(config.policy, key, 'ops.write')
        const id = assertRecordKey(args.id)
        const current = await runtime.gateway.request(key, env, {
          path: `asyncoperations(${id})`,
          query: { $select: 'name,statecode,statuscode,operationtype' },
          capability: 'ops.read',
          signal: exec?.signal,
          tool: 'dv_job',
        })
        const job = current.data ?? {}
        if (job.statecode === 3) {
          throw new DvError(`作业 ${id} 已经结束（${label(STATUSES, job.statuscode)}），没有可取消的执行。`, {
            code: 'job-finished',
            hint: '只有等待/执行中的作业能取消；失败作业请修复根因后在来源处重新触发。',
          })
        }
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `取消系统作业：${job.name ?? id}`,
          question: `在 ${key} 取消「${label(TYPES, job.operationtype)}」作业 ${id}？`,
          detail: [
            `环境：${key}（${env.url}）`,
            `作业：${job.name ?? '（无名称）'}`,
            `当前状态：${label(STATES, job.statecode)} / ${label(STATUSES, job.statuscode)}`,
            `理由：${args.rationale ?? '（未填写）'}`,
            '',
            '取消后作业标记为「已取消」（statecode 3 / statuscode 32），不会继续推进；已经写下的副作用不会回滚。',
          ].join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消本次操作。')
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `asyncoperations(${id})`,
          body: { statecode: 3, statuscode: 32 },
          capability: 'ops.write',
          signal: exec?.signal,
          tool: 'dv_job',
        })
        const after = await runtime.gateway
          .request(key, env, {
            path: `asyncoperations(${id})`,
            query: { $select: 'statecode,statuscode' },
            capability: 'ops.read',
            signal: exec?.signal,
            tool: 'dv_job',
          })
          .then((response) => response.data)
          .catch(() => undefined)
        return textOut([
          `已请求取消系统作业 ${id}。`,
          after ? `当前状态：${label(STATES, after.statecode)} / ${label(STATUSES, after.statuscode)}` : '',
          after && after.statuscode !== 32
            ? '注意：状态尚未变成「已取消」，Dataverse 可能在当前步骤结束后才生效；稍后用 get 复查。'
            : '',
        ].filter(Boolean).join('\n'))
      }

      throw new DvError(`未知 action：${action}`, { code: 'bad-action', hint: '可用：list, get, cancel。' })
    },
  })
}
