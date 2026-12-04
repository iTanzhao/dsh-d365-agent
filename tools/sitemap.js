/**
 * `dv_sitemap` — site maps and model-driven apps, read only.
 *
 * The site map is a single row in `sitemaps` (`sitemapnameunique`,
 * `sitemapxml`): areas → groups → subareas, each pointing at a table or URL.
 * Apps are `appmodule` rows; `appmodulexmlmanaged` is the managed projection,
 * the live composition is in `appmodulecomponents` (read with dv_query when
 * needed).
 *
 * Read only (`data.read`): editing the site map belongs to the app designer.
 */
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'
import { table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))

const CLIENT = { 1: 'Web', 2: 'Unified Interface', 4: 'Outlook', 5: 'Unified/App', 8: 'Mobile', 9: 'Mobile offline' }
const clientLabel = (value) => (CLIENT[value] ? `${value} ${CLIENT[value]}` : String(value ?? ''))

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_sitemap',
    description:
      'Read the site map (navigation: areas / groups / subareas) and model-driven apps: list apps, list site maps, '
      + 'show one site map\'s XML. Read-only (`data.read`).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'show', 'apps'], description: 'list site maps / show one / apps.' },
        id: { type: 'string', description: 'sitemapid for show.' },
        top: { type: 'integer', description: 'Rows to return (1-200, default 20).' },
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
      const tool = 'dv_sitemap'
      const top = Math.min(Math.max(Number(args.top ?? 20) || 20, 1), 200)

      if (args.action === 'show') {
        if (!args.id || !isGuid(args.id)) throw new DvError('show 需要 id（sitemapid）。', { code: 'bad-args' })
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `sitemaps(${args.id})`,
          query: { $select: 'sitemapid,sitemapnameunique,sitemapxml,showhome,isappaware,modifiedon' },
          capability: 'data.read',
          signal,
          tool,
        })
        const row = response?.data ?? {}
        const xml = String(row.sitemapxml ?? '')
        const areas = [...xml.matchAll(/<Area\b[^>]*Id="([^"]+)"/g)].map((match) => match[1])
        const groups = [...xml.matchAll(/<Group\b[^>]*Id="([^"]+)"/g)].map((match) => match[1])
        return textOut([
          `站点地图：${row.sitemapnameunique ?? '（未命名，组织默认站点地图）'}`,
          `区域 ${areas.length} 个：${areas.slice(0, 20).join(' / ')}${areas.length > 20 ? ' …' : ''}`,
          `分组 ${groups.length} 个：${groups.slice(0, 30).join(' / ')}${groups.length > 30 ? ' …' : ''}`,
          `首页可见：${row.showhome ? '是' : '否'}；应用感知：${row.isappaware ? '是' : '否'}`,
          '',
          xml.slice(0, 6000),
          xml.length > 6000 ? `\n…（sitemapxml 共 ${xml.length} 字符，已截断）` : '',
        ].join('\n'))
      }

      if (args.action === 'apps') {
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'appmodules',
          query: {
            $select: 'appmoduleid,name,uniquename,clienttype,isdefault,statecode,url,modifiedon',
            $filter: 'statecode eq 0',
            $orderby: 'name asc',
            $top: top,
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = response?.data?.value ?? []
        if (!rows.length) return textOut('没有已发布的应用。')
        const body = table(rows.map((row) => ({
          name: row.name ?? '',
          unique: row.uniquename ?? '',
          client: clientLabel(row.clienttype),
          def: row.isdefault ? '是' : '',
          modified: String(row.modifiedon ?? '').slice(0, 10),
          id: row.appmoduleid,
        })), [
          { key: 'name', label: '名称' },
          { key: 'unique', label: '唯一名' },
          { key: 'client', label: '客户端' },
          { key: 'def', label: '默认' },
          { key: 'modified', label: '修改' },
          { key: 'id', label: 'appmoduleid' },
        ])
        return textOut(`环境 ${key}：已发布应用 ${rows.length} 个\n${body}`)
      }

      const response = await runtime.gateway.request(key, env, {
        method: 'GET',
        path: 'sitemaps',
        query: { $select: 'sitemapid,sitemapnameunique,showhome,isappaware,modifiedon', $orderby: 'sitemapnameunique asc', $top: top },
        capability: 'data.read',
        signal,
        tool,
      })
      const rows = response?.data?.value ?? []
      if (!rows.length) return textOut('没有站点地图。')
      const body = table(rows.map((row) => ({
        name: row.sitemapnameunique ?? '（未命名，默认站点地图）',
        home: row.showhome ? '是' : '否',
        aware: row.isappaware ? '是' : '否',
        modified: String(row.modifiedon ?? '').slice(0, 10),
        id: row.sitemapid,
      })), [
        { key: 'name', label: '名称' },
        { key: 'home', label: '显示首页' },
        { key: 'aware', label: '应用感知' },
        { key: 'modified', label: '修改' },
        { key: 'id', label: 'sitemapid' },
      ])
      return textOut(`环境 ${key}：站点地图 ${rows.length} 个\n${body}\n\n用 action=show id=<sitemapid> 看导航结构，action=apps 看模型驱动应用。`)
    },
  })
}
