/**
 * `dv_dashboard` — dashboards are `systemform` rows with `type = 0` (main
 * forms are 2, quick view forms 7). The layout lives in `formxml`: a
 * `<Dashboard>` document whose `<Grid>` parts point at saved queries and whose
 * `<Visualization>` parts point at charts.
 *
 * Read only (`data.read`): dashboard edits belong to the designer.
 */
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'
import { table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))

function textOf(xml, tag) {
  const list = []
  for (const match of String(xml ?? '').matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))) list.push(match[1].trim())
  return list
}

function refsOf(xml) {
  const grids = [...String(xml ?? '').matchAll(/<Grid\b[^>]*>/g)].length
  const charts = [...String(xml ?? '').matchAll(/<Visualization\b[^>]*>/g)].length
  return { grids, charts }
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_dashboard',
    description:
      'Read model-driven app dashboards (`systemform` type 0): list them with the table they target, and show one '
      + 'dashboard\'s layout XML with the grids and charts it references. Read-only (`data.read`).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'show'], description: 'What to do.' },
        id: { type: 'string', description: 'systemform formid for show.' },
        name: { type: 'string', description: 'Dashboard name (used by list as a filter).' },
        top: { type: 'integer', description: 'Rows to return (1-200, default 50).' },
        environment: { type: 'string', description: 'Environment key; the default is used when omitted.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } },
      render(_args, value) {
        return [{ type: 'text', text: value?.text ?? '' }]
      },
    },
    async execute(args, exec) {
      const { key, env } = await runtime.findEnv(args)
      const config = await runtime.cfg()
      assertCapability(config.policy, key, 'data.read')
      const signal = exec?.signal
      const tool = 'dv_dashboard'
      const esc = (value) => String(value).replace(/'/g, "''")
      const top = Math.min(Math.max(Number(args.top ?? 50) || 50, 1), 200)

      if (args.action === 'show') {
        if (!args.id || !isGuid(args.id)) throw new DvError('show 需要 id（formid）。', { code: 'bad-args' })
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `systemforms(${args.id})`,
          query: { $select: 'formid,name,type,objecttypecode,description,formxml,isdefault,modifiedon' },
          capability: 'data.read',
          signal,
          tool,
        })
        const row = response?.data ?? {}
        if (row.type !== 0) return textOut(`formid ${args.id} 是表单（type=${row.type}），不是仪表板。`)
        const xml = String(row.formxml ?? '')
        const refs = refsOf(xml)
        const names = textOf(xml, 'Title').slice(0, 12)
        return textOut([
          `仪表板：${row.name ?? args.id}`,
          `目标表：${row.objecttypecode ?? '（无）'}${row.isdefault ? '，默认仪表板' : ''}`,
          row.description ? `描述：${row.description}` : '',
          `布局：${refs.grids} 个列表部件、${refs.charts} 个图表部件`,
          names.length ? `部件标题：${names.join(' / ')}` : '',
          '',
          xml.slice(0, 6000),
          xml.length > 6000 ? `\n…（formxml 共 ${xml.length} 字符，已截断）` : '',
        ].filter(Boolean).join('\n'))
      }

      const query = { $select: 'formid,name,objecttypecode,description,isdefault,modifiedon', $filter: 'type eq 0', $orderby: 'name asc', $top: top }
      if (args.name) query.$filter = `type eq 0 and name eq '${esc(args.name)}'`
      const response = await runtime.gateway.request(key, env, { method: 'GET', path: 'systemforms', query, capability: 'data.read', signal, tool })
      const rows = response?.data?.value ?? []
      if (!rows.length) return textOut('没有找到仪表板。')
      const body = table(rows.map((row) => ({
        name: row.name ?? '',
        entity: row.objecttypecode ?? '（多表）',
        def: row.isdefault ? '是' : '',
        modified: String(row.modifiedon ?? '').slice(0, 10),
        id: row.formid,
      })), [
        { key: 'name', label: '名称' },
        { key: 'entity', label: '目标表' },
        { key: 'def', label: '默认' },
        { key: 'modified', label: '修改' },
        { key: 'id', label: 'formid' },
      ])
      return textOut(`环境 ${key}：仪表板 ${rows.length} 个\n${body}\n\n用 action=show id=<formid> 看布局与引用的列表/图表。`)
    },
  })
}
