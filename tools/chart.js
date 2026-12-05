/**
 * `dv_chart` — charts (`savedqueryvisualization`) and personal charts
 * (`userqueryvisualization`), read only.
 *
 * Charts are rows: `name`, `primaryentitytypecode`, `charttype`, and the XML
 * that actually defines the picture (`datadescription` = the series/aggregate,
 * `presentationdescription` = the layout). Reading the XML is how "this chart
 * is wrong" gets answered without opening the designer.
 */
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'
import { table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const SELECT = 'savedqueryvisualizationid,name,description,primaryentitytypecode,charttype,isdefault,createdon,modifiedon,datadescription,presentationdescription'
const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))

const CHART_TYPES = { 0: '柱状/条形', 1: '饼图', 2: '漏斗', 3: '折线', 4: '标签/卡片', 5: '仪表板部件', 6: '关系图', 7: 'Web 资源', 8: '日历', 9: '表格' }
const typeLabel = (value) => (CHART_TYPES[value] ? `${value} ${CHART_TYPES[value]}` : String(value ?? ''))

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_chart',
    description:
      'Read charts: list system (or personal) charts for a table and show one chart\'s definition (data + presentation '
      + 'XML). Read-only (`data.read`). Writing charts is not supported; it stays in the chart designer.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'show'], description: 'What to do.' },
        entity: { type: 'string', description: 'Table logical name to filter the list, e.g. account.' },
        id: { type: 'string', description: 'savedqueryvisualizationid for show (system charts only).' },
        source: { type: 'string', enum: ['system', 'personal'], description: 'list: which collection (default system).' },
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
      const tool = 'dv_chart'
      const esc = (value) => String(value).replace(/'/g, "''")
      const top = Math.min(Math.max(Number(args.top ?? 50) || 50, 1), 200)

      if (args.action === 'show') {
        if (!args.id || !isGuid(args.id)) throw new DvError('show 需要 id（savedqueryvisualizationid）。', { code: 'bad-args' })
        const collection = args.source === 'personal' ? 'userqueryvisualizations' : 'savedqueryvisualizations'
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `${collection}(${args.id})`,
          query: { $select: SELECT },
          capability: 'data.read',
          signal,
          tool,
        })
        const row = response?.data ?? {}
        const lines = [
          `图表：${row.name ?? args.id}（${typeLabel(row.charttype)}）`,
          `表：${row.primaryentitytypecode ?? ''}${row.isdefault ? '，默认图表' : ''}`,
          row.description ? `描述：${row.description}` : '',
          '',
          '数据定义（datadescription）：',
          String(row.datadescription ?? '').slice(0, 4000),
          '',
          '呈现定义（presentationdescription）：',
          String(row.presentationdescription ?? '').slice(0, 2000),
        ].filter(Boolean)
        return textOut(lines.join('\n'))
      }

      const personal = args.source === 'personal'
      const path = personal ? 'userqueryvisualizations' : 'savedqueryvisualizations'
      const idField = personal ? 'userqueryvisualizationid' : 'savedqueryvisualizationid'
      const query = {
        $select: `${idField},name,primaryentitytypecode,isdefault,modifiedon`,
        $orderby: 'name asc',
        $top: top,
      }
      if (args.entity) query.$filter = `primaryentitytypecode eq '${esc(args.entity)}'`
      const response = await runtime.gateway.request(key, env, { method: 'GET', path, query, capability: 'data.read', signal, tool })
      const rows = response?.data?.value ?? []
      if (!rows.length) return textOut(`没有${args.entity ? ` ${args.entity} 的` : ''}${personal ? '个人' : '系统'}图表。`)
      const body = table(rows.map((row) => ({
        name: row.name ?? '',
        entity: row.primaryentitytypecode ?? '',
        def: row.isdefault ? '是' : '',
        modified: String(row.modifiedon ?? '').slice(0, 10),
        id: row[idField],
      })), [
        { key: 'name', label: '名称' },
        { key: 'entity', label: '表' },
        { key: 'def', label: '默认' },
        { key: 'modified', label: '修改' },
        { key: 'id', label: 'id' },
      ])
      return textOut(`环境 ${key}：${personal ? '个人' : '系统'}图表 ${rows.length} 个\n${body}\n\n用 action=show id=<id>（仅系统图表）看数据/呈现定义。`)
    },
  })
}
