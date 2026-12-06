/**
 * `dv_audit` — the audit trail (audits), the table that answers "who changed
 * what, and from what to what".
 *
 * Dataverse only writes audit rows for tables and columns that have auditing
 * turned on; an empty result usually means "auditing is off for this table or
 * column", not "nothing happened". The tool says that instead of pretending.
 *
 * `changedata` is a JSON string: `{ changedAttributes: [{ logicalName,
 * oldValue, newValue }] }`. Update rows carry it; create/delete rows usually
 * do not, so the history view falls back to "created / deleted".
 *
 * Read-only (`data.read`); enabling auditing is a schema change and stays in
 * dv_metadata_write territory / the maker UI.
 */
import { assertRecordKey, firstLine, kv, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'

export const OPERATIONS = {
  1: '创建', 2: '更新', 3: '删除', 4: '访问', 5: 'Upsert', 115: '存档', 116: '保留', 117: '回滚保留', 118: '恢复', 200: '自定义操作',
}

export const ACTIONS = {
  0: '未知', 1: '创建', 2: '更新', 3: '删除', 4: '启用', 5: '停用', 11: '级联', 12: '合并', 13: '分配',
  14: '共享', 15: '读取', 16: '关闭', 17: '取消', 18: '完成', 20: '解决', 21: '重开', 22: '履行', 23: '付款',
  24: '符合条件', 25: '不符合条件', 26: '提交', 27: '拒绝', 28: '批准', 29: '开票', 30: '保持', 33: '关联',
  34: '取消关联', 41: '设置状态', 44: '赢单', 45: '输单', 47: '重新计划', 48: '修改共享', 49: '取消共享',
  61: '克隆', 100: '删除表', 101: '删除列', 102: '表级审计变更', 103: '列级审计变更', 104: '组织级审计变更',
  105: '表审计已开启', 106: '列审计已开启', 107: '审计已启用', 108: '表审计已停止', 109: '列审计已停止',
  110: '审计已禁用', 111: '审计日志删除', 112: '用户访问审计已开启', 113: '用户访问审计已停止',
}

const OP_NAMES = {
  create: 1, update: 2, delete: 3, access: 4, upsert: 5,
}

function opLabel(value) {
  const text = OPERATIONS[value]
  return text ? `${value} ${text}` : String(value ?? '')
}

function actionLabel(value) {
  const text = ACTIONS[value]
  return text ? `${value} ${text}` : String(value ?? '')
}

/** `changedata` → [{ field, old, new }] (empty when the row has none). */
export function parseChangedata(text) {
  if (!text) return []
  try {
    const data = JSON.parse(text)
    const list = Array.isArray(data?.changedAttributes) ? data.changedAttributes : []
    return list
      .filter((item) => item && item.logicalName)
      .map((item) => ({
        field: String(item.logicalName),
        old: item.oldValue === undefined ? '' : String(item.oldValue),
        new: item.newValue === undefined ? '' : String(item.newValue),
      }))
  } catch {
    return []
  }
}

function shortValue(value, limit = 30) {
  const text = String(value ?? '')
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

/** "a: 1 → 2；b: x → y" capped so a wide table stays readable. */
export function summarizeChanges(changes, limit = 2) {
  if (changes.length === 0) return ''
  const parts = changes.slice(0, limit).map((change) => `${change.field}: ${shortValue(change.old)} → ${shortValue(change.new)}`)
  const extra = changes.length > limit ? ` 等 ${changes.length} 个字段` : ''
  return parts.join('；') + extra
}

function when(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function userOf(row) {
  const user = row?.userid
  if (!user) return String(row?._userid_value ?? '')
  return user.domainname ? `${user.fullname ?? ''}（${user.domainname}）` : String(user.fullname ?? '')
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_audit',
    description:
      'Read the Dataverse audit trail: list audit rows by table/record/user/operation, or show one record\'s change '
      + 'history with old → new values per column. Read-only (`data.read`). Empty results usually mean auditing is not '
      + 'enabled on the table or on the columns (Dataverse only audits what was switched on), not that nothing changed.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['query', 'history'], description: 'What to do.' },
        entity: { type: 'string', description: 'Table logical name, e.g. account (for query: filter; for history: required).' },
        id: { type: 'string', description: 'Record GUID: audit rows for one record (history requires it).' },
        user: { type: 'string', description: 'systemuserid GUID: only rows caused by this user.' },
        operation: { type: 'string', enum: ['create', 'update', 'delete', 'access', 'upsert'], description: 'For query: operation type.' },
        hours: { type: 'integer', description: 'Look-back window in hours (1-8760, default 168 = 7 days).' },
        top: { type: 'integer', description: 'Rows to return (1-200, default 20).' },
        detail: { type: 'string', enum: ['summary', 'full'], description: 'For history: summary lists the first 10 changes (default); full lists all.' },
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
      const action = String(args.action ?? 'query')
      const config = await runtime.cfg()
      assertCapability(config.policy, key, 'data.read')

      const hours = Math.min(Math.max(Number(args.hours ?? 168) || 168, 1), 8760)
      const since = new Date(Date.now() - hours * 3600 * 1000).toISOString()
      const top = Math.min(Math.max(Number(args.top ?? 20) || 20, 1), 200)

      const filters = [`createdon ge ${since}`]
      if (args.id) {
        filters.push(`_objectid_value eq ${assertRecordKey(args.id)}`)
      } else if (args.entity) {
        filters.push(`objecttypecode eq '${String(args.entity).replace(/'/g, "''")}'`)
      }
      if (args.user) {
        const user = String(args.user).trim()
        if (!/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(user)) {
          const error = new DvError(`无效的用户 id：${user}`, { code: 'bad-user', hint: 'user 只接受 systemuserid GUID；先用 dv_query 在 systemusers 表里查 id。' })
          throw error
        }
        filters.push(`_userid_value eq ${user}`)
      }
      if (args.operation) {
        const operation = OP_NAMES[String(args.operation)]
        if (operation === undefined) {
          throw new DvError(`未知的 operation：${args.operation}`, { code: 'bad-operation', hint: '可用：create / update / delete / access / upsert。' })
        }
        filters.push(`operation eq ${operation}`)
      }

      if (action === 'history' && !args.id) {
        throw new DvError('history 需要记录 id', { code: 'missing-id', hint: '先 dv_query 查记录 id（或从用户给的链接里取 GUID）。' })
      }

      // Some deployments refuse the column-level payload ("changedata") on the
      // audit entity. Reading the row is still useful without it, so retry once
      // without the column and say that the before/after values are unavailable.
      const query = (withChangedata) => ({
        $select: withChangedata
          ? 'auditid,createdon,operation,action,objecttypecode,changedata,attributemask,_userid_value'
          : 'auditid,createdon,operation,action,objecttypecode,attributemask,_userid_value',
        $filter: filters.join(' and '),
        $orderby: 'createdon desc',
        $top: top,
        $expand: 'userid($select=fullname,domainname)',
      })
      let response
      let changedataUnavailable = false
      try {
        response = await runtime.gateway.request(key, env, {
          path: 'audits',
          capability: 'data.read',
          signal: exec?.signal,
          tool: 'dv_audit',
          query: query(true),
        })
      } catch (error) {
        if (!/0x80060888|changedata/i.test(String(error?.message ?? ''))) throw error
        changedataUnavailable = true
        response = await runtime.gateway.request(key, env, {
          path: 'audits',
          capability: 'data.read',
          signal: exec?.signal,
          tool: 'dv_audit',
          query: query(false),
        })
      }
      const rows = response.data?.value ?? []
      const scope = args.id ? `记录 ${args.id}` : args.entity ? `表 ${args.entity}` : '全组织'
      const windowText = `最近 ${hours} 小时`

      if (rows.length === 0) {
        return textOut([
          `环境 ${key}：${scope}在${windowText}内没有审计记录。`,
          '不一定是"没人改过"：Dataverse 只记录开启了审计的表和列。',
          '排查：dv_metadata_read 看该表（或经典界面「表 → 审计」），表级审计关着时整表无记录；表开了但列没开，只看得到已开列。',
          '如果确实需要审计，请在这个环境的界面里开启该表/该列的审计，再重新操作一次。',
        ].join('\n'))
      }

      if (action === 'history') {
        const blocks = rows.map((row) => {
          const changes = parseChangedata(row.changedata)
          const head = `${when(row.createdon)}  ${actionLabel(row.action)}  ${userOf(row)}`
          if (changes.length > 0) {
            return [head, ...changes.map((change) => `  ${change.field}: ${shortValue(change.old, 200)} → ${shortValue(change.new, 200)}`)].join('\n')
          }
          if (row.operation === 1) return `${head}\n  （新建记录${row.attributemask ? `，列掩码 ${row.attributemask}` : ''}）`
          if (row.operation === 3) return `${head}\n  （删除记录）`
          return `${head}\n  （无列级变更数据${row.attributemask ? `，列掩码 ${row.attributemask}` : '；该表可能只开了表级审计'}）`
        })
        return textOut([
          `环境 ${key}：${scope}的变更历史（${rows.length} 条，${windowText}）`,
          '',
          blocks.join('\n\n'),
          '',
          '说明：列级审计没开启时，只能看到"有人改过"，看不到改前改后的值。' + (changedataUnavailable ? '\n该环境不允许读取列级变更（changedata），本次只看得到操作与用户。' : ''),
        ].join('\n'))
      }

      const lines = rows.map((row) => {
        const changes = parseChangedata(row.changedata)
        return {
          time: when(row.createdon),
          operation: opLabel(row.operation),
          action: actionLabel(row.action),
          user: userOf(row),
          change: summarizeChanges(changes) || (row.operation === 1 ? '新建' : row.operation === 3 ? '删除' : ''),
          id: row.auditid,
        }
      })
      const header = `环境 ${key}：${scope}${windowText}内的审计记录 ${rows.length} 条（按时间倒序）`
      const body = table(lines, [
        { key: 'time', label: '时间' },
        { key: 'operation', label: '操作' },
        { key: 'action', label: '事件' },
        { key: 'user', label: '用户' },
        { key: 'change', label: '变更' },
      ])
      return textOut([header, body, '', '用 action=history 加记录 id 看改前改后的逐字段明细；auditid 用于在系统里定位单条记录。'].join('\n'))
    },
  })
}
