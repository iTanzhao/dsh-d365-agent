/**
 * `dv_workflow` — read classic workflows, business rules, actions and processes.
 *
 * All of them live in the `workflows` table and are told apart by `category`:
 * a business rule and a workflow are the same row type, so "why did this rule
 * not fire" and "why did this workflow not run" are answered from one place.
 * Activation is a `workflow.write` change: set-state flips the definition row
 * (0/1 draft, 1/2 activated) after a confirmation card, then reads it back.
 * Flipping a live process changes behaviour for every user — the card says so.
 *
 * `primaryentity: none` is normal — it means the process is not bound to one
 * table (actions, modern flows, some business rules).
 */
import { DvError } from '../lib/errors.js'
import { table, kv, json, firstLine } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'show', 'set-state']

/** category picklist on `workflow`. */
const CATEGORY = {
  0: '工作流',
  1: '对话',
  2: '业务规则',
  3: '操作',
  4: '业务过程流',
  5: '云流',
  6: '桌面流',
}

/** type picklist: definition rows are what a maker edits; activation rows are runtime copies. */
const TYPE = { 1: '定义', 2: '激活', 3: '模板' }

const STATE = { 0: '草稿', 1: '已激活', 2: '已暂停' }
const MODE = { 0: '后台', 1: '实时' }
const SCOPE = { 1: '用户', 2: '业务部门', 3: '父级:子级业务部门', 4: '组织' }

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))
const esc = (value) => String(value).replace(/'/g, "''")

/**
 * What `show` needs: the trigger and scope columns are read by `triggers()`,
 * `kv()` and the type=1 note below. Kept as one constant so the id path and the
 * name path cannot drift apart.
 */
const SHOW_SELECT = 'workflowid,name,category,type,statecode,primaryentity,mode,scope,ondemand,triggeroncreate,triggeronupdateattributelist,triggerondelete,modifiedon'

function triggers(row) {
  const parts = []
  if (row.triggeroncreate) parts.push('创建')
  if (row.triggeronupdateattributelist) parts.push(`更新(${row.triggeronupdateattributelist})`)
  if (row.triggerondelete) parts.push('删除')
  if (row.ondemand) parts.push('按需')
  return parts.length ? parts.join(' / ') : '—'
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_workflow',
    description:
      'Read classic workflows, business rules, actions and business process flows from the `workflows` table: '
      + 'list by table/category/state/name, show one with its triggers, scope and definition, or set-state to activate/deactivate it. '
      + 'set-state needs `workflow.write` and a confirmation: a wrong flip changes behaviour for every user.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'list / show / set-state.' },
        activate: { type: 'boolean', description: 'For set-state: true activates, false deactivates.' },
        id: { type: 'string', description: 'workflowid GUID for show.' },
        name: { type: 'string', description: 'Process name (contains match for list; exact for show).' },
        entity: { type: 'string', description: 'Bound table logical name, e.g. account (primaryentity).' },
        category: { type: 'string', enum: Object.keys(CATEGORY), description: '0 工作流 / 1 对话 / 2 业务规则 / 3 操作 / 4 业务过程流 / 5 云流 / 6 桌面流.' },
        type: { type: 'string', enum: ['1', '2'], description: '1 定义（maker 编辑的那条）/ 2 激活（运行时副本，触发器状态在这条上）.' },
        state: { type: 'string', enum: ['draft', 'activated', 'suspended'], description: 'Lifecycle state filter.' },
        top: { type: 'integer', description: 'Rows to return (1-200, default 20).' },
        raw: { type: 'boolean', description: 'For show: include the xaml/clientdata definition (truncated).' },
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
      const tool = 'dv_workflow'
      const top = Math.min(200, Math.max(1, Number(args.top) || 20))

      if (args.action === 'list') {
        const filters = []
        if (args.name) filters.push(`contains(name,'${esc(args.name)}')`)
        if (args.entity) filters.push(`primaryentity eq '${esc(args.entity)}'`)
        if (args.category !== undefined) filters.push(`category eq ${Number(args.category)}`)
        if (args.type !== undefined) filters.push(`type eq ${Number(args.type)}`)
        if (args.state) {
          const code = { draft: 0, activated: 1, suspended: 2 }[args.state]
          if (code === undefined) throw new DvError(`未知 state：${args.state}`, { code: 'bad-args' })
          filters.push(`statecode eq ${code}`)
        }
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'workflows',
          query: {
            ...(filters.length ? { $filter: filters.join(' and ') } : {}),
            $select: 'workflowid,name,category,type,statecode,primaryentity,mode,scope,ondemand,triggeroncreate,triggeronupdateattributelist,triggerondelete,modifiedon',
            $orderby: 'modifiedon desc',
            $top: top,
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = (response?.data?.value ?? []).map((row) => ({
          name: firstLine(row.name, 46),
          category: CATEGORY[row.category] ?? String(row.category),
          type: row.type === 2 ? '激活' : '定义',
          state: STATE[row.statecode] ?? row.statecode,
          entity: row.primaryentity === 'none' ? '—' : row.primaryentity,
          trigger: triggers(row),
          modified: String(row.modifiedon ?? '').slice(0, 16),
          id: row.workflowid,
        }))
        if (!rows.length) return textOut(`环境 ${key}：没有匹配的流程。\n提示：按条件名/表/类别/状态再试；业务规则与工作流都在 workflows 表。`)
        return textOut(`环境 ${key}：${rows.length} 个流程（按修改时间倒序）\n${table(rows, ['name', 'category', 'type', 'state', 'entity', 'trigger', 'modified', 'id'])}\n提示：同名两条=定义（trigger —）+ 激活副本（触发器状态在激活那条上）；用 type=1 只看定义。`)
      }

      if (args.action === 'show') {
        if (!args.id && !args.name) throw new DvError('show 需要 id 或 name。', { code: 'bad-args' })
        let row
        if (args.id) {
          if (!isGuid(args.id)) throw new DvError('id 不是 GUID。', { code: 'bad-args' })
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: `workflows(${args.id})`,
            query: {
              $select: args.raw
                ? `${SHOW_SELECT},xaml,clientdata,definition,description`
                : SHOW_SELECT,
            },
            capability: 'data.read',
            signal,
            tool,
          })
          row = response?.data
        } else {
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'workflows',
            query: {
              $filter: `name eq '${esc(args.name)}'`,
              $select: args.raw
                ? `${SHOW_SELECT},xaml,clientdata,definition,description`
                : SHOW_SELECT,
              $top: 5,
            },
            capability: 'data.read',
            signal,
            tool,
          })
          const rows = response?.data?.value ?? []
          if (!rows.length) throw new DvError(`找不到流程「${args.name}」。`, { code: 'workflow-not-found', hint: '用 dv_workflow list name=<片段> 找名字。' })
          if (rows.length > 1) {
            const definition = rows.find((item) => item.type === 1)
            if (!definition) {
              throw new DvError(`流程名不唯一：「${args.name}」`, {
                code: 'ambiguous-workflow',
                hint: `用 id 指定：${rows.map((item) => item.workflowid).join(' / ')}`,
              })
            }
            row = definition
          } else {
            row = rows[0]
          }
        }
        if (!row?.workflowid) throw new DvError('读不到流程记录。', { code: 'workflow-not-found' })
        const lines = [
          `环境 ${key}（${env.url}）：${row.name}`,
          '',
          kv({
            类别: CATEGORY[row.category] ?? row.category,
            类型: TYPE[row.type] ?? row.type,
            状态: STATE[row.statecode] ?? row.statecode,
            绑定表: row.primaryentity === 'none' ? '（不绑定单表）' : row.primaryentity,
            触发器: row.type === 1 && row.triggeroncreate == null
              ? '（在激活副本上，见下）'
              : triggers(row),
            运行模式: MODE[row.mode] ?? row.mode,
            范围: SCOPE[row.scope] ?? row.scope,
            修改时间: row.modifiedon,
            workflowid: row.workflowid,
          }),
        ]
        if (row.type === 1) {
          lines.push('', '说明：type=1 是定义行，触发器是否开启记在 type=2 激活副本上；用 dv_workflow list name=<同名> type=2 看运行配置。')
        }
        if (args.raw) {
          const full = row.xaml !== undefined || row.clientdata !== undefined || row.definition !== undefined || row.description !== undefined
            ? row
            : (await runtime.gateway.request(key, env, {
              method: 'GET',
              path: `workflows(${row.workflowid})`,
              query: { $select: 'xaml,clientdata,definition,description' },
              capability: 'data.read',
              signal,
              tool,
            }))?.data ?? {}
          if (full.description) lines.push('', `描述：${firstLine(full.description, 200)}`)
          if (full.xaml) lines.push('', `定义（xaml，截断）：`, String(full.xaml).slice(0, 20000))
          if (full.clientdata) lines.push('', `clientdata（截断）：`, String(full.clientdata).slice(0, 12000))
          if (full.definition) lines.push('', `definition（截断）：`, String(full.definition).slice(0, 12000))
          if (!full.xaml && !full.clientdata && !full.definition) lines.push('', '该流程没有可读的定义文本（云流/桌面流的定义不在这些列）。')
        } else {
          lines.push('', '提示：加 raw=true 可看 xaml/clientdata 定义。只读工具，激活/停用请在 maker 界面操作。')
        }
        return textOut(lines.join('\n'))
      }

      if (args.action === 'set-state') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'workflow.write')
        if (typeof args.activate !== 'boolean') {
          throw new DvError('set-state 需要 activate=true 或 false。', { code: 'bad-args' })
        }
        if (!args.id && !args.name) throw new DvError('set-state 需要 id 或 name。', { code: 'bad-args' })
        let row
        if (args.id) {
          if (!isGuid(args.id)) throw new DvError('id 不是 GUID。', { code: 'bad-args' })
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: `workflows(${args.id})`,
            query: { $select: 'workflowid,name,category,type,statecode,primaryentity' },
            capability: 'data.read',
            signal,
            tool,
          })
          row = response?.data
        } else {
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'workflows',
            query: {
              $filter: `name eq '${esc(args.name)}'`,
              $select: 'workflowid,name,category,type,statecode,primaryentity',
              $top: 5,
            },
            capability: 'data.read',
            signal,
            tool,
          })
          const rows = response?.data?.value ?? []
          if (!rows.length) throw new DvError(`找不到流程「${args.name}」。`, { code: 'workflow-not-found', hint: '用 dv_workflow list name=<片段> 找名字。' })
          row = rows.find((item) => item.type === 1) ?? rows[0]
          if (!row) throw new DvError('读不到流程记录。', { code: 'workflow-not-found' })
        }
        if (![0, 2, 3, 4].includes(Number(row.category))) {
          throw new DvError(`该类别不支持在工具里切换状态：${CATEGORY[row.category] ?? row.category}`, {
            code: 'workflow-category',
            hint: '云流/桌面流请在 Power Automate 里停用；对话流不支持。',
          })
        }
        const becoming = args.activate
          ? { statecode: 1, statuscode: 2 }
          : { statecode: 0, statuscode: 1 }
        if (row.statecode === becoming.statecode) {
          return textOut(`「${row.name}」已经是${args.activate ? '激活' : '停用'}状态（${STATE[row.statecode] ?? row.statecode}），未做修改。`)
        }
        const confirmed = await runtime.confirm(ctx, exec, {
          header: args.activate ? '激活流程' : '停用流程',
          question: `${args.activate ? '激活' : '停用'}「${row.name}」？`,
          detail: `环境：${key}（${env.url}）\n类别：${CATEGORY[row.category] ?? row.category}\n当前状态：${STATE[row.statecode] ?? row.statecode} → ${args.activate ? '已激活' : '草稿'}\n\n影响：这条${CATEGORY[row.category] ?? '流程'}对所有用户立即生效；停用会让它不再触发，激活会让它立刻开始执行。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未修改流程。')
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `workflows(${row.workflowid})`,
          body: becoming,
          capability: 'workflow.write',
          signal,
          tool,
        })
        const after = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `workflows(${row.workflowid})`,
          query: { $select: 'statecode,statuscode,type' },
          capability: 'data.read',
          signal,
          tool,
        })
        return textOut(`已${args.activate ? '激活' : '停用'}「${row.name}」（${row.workflowid}）\n当前状态：${STATE[after?.data?.statecode] ?? after?.data?.statecode}（type=${after?.data?.type}）\n\n提示：激活副本（type=2）由平台维护，工具里看到同名两行是正常的。`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}
