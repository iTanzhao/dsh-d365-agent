/**
 * `dv_search` — Dataverse relevance search.
 *
 * Calls the search service (`/api/search/v1.0/query`, POST), which is the
 * organization-wide full-text index: it matches across tables that were
 * configured for search, not one table at a time. It must be enabled in the
 * environment (Settings → System Settings → General → Enable relevance search);
 * when it is off the service answers 501 and the gateway rewrites that into the
 * path that turns it on.
 *
 * The result shape is the platform's, not ours: rows carry `@search.score`,
 * `@search.entityname`, and table columns. The renderer picks the id and the
 * primary name defensively so a table with a different primary column still
 * reads correctly.
 */
import { DvError } from '../lib/errors.js'
import { textOut } from '../lib/tool-runtime.js'
import { table } from '../lib/format.js'

const ACTIONS = ['query']

function primaryName(row) {
  return row.name ?? row.fullname ?? row.subject ?? row.title ?? row.new_name ?? '(未命名)'
}

function recordId(row) {
  if (row['@search.objectid']) return row['@search.objectid']
  const idKey = Object.keys(row).find((key) => /^(?!@).*id$/.test(key) && typeof row[key] === 'string')
  return idKey ? row[idKey] : ''
}

function entityOf(row) {
  return row['@search.entityname'] ?? row['@search.entitytype'] ?? ''
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_search',
    description:
      'Full-text search across the whole organization (Dataverse search): find records by words without knowing the '
      + 'table. Needs `data.read` and relevance search enabled in that environment. For exact filtering over one table '
      + 'use dv_query instead; search is ranked, not exact.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'search'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do (query).' },
        search: { type: 'string', description: 'Words to look for; supports the search syntax (+, -, quotes).' },
        entities: { type: 'string', description: 'Comma-separated table names to restrict to, e.g. account,contact.' },
        filter: { type: 'string', description: 'Platform filter expression, e.g. "statecode eq 0".' },
        orderby: { type: 'string', description: 'Ordering, e.g. "createdon desc".' },
        top: { type: 'integer', description: 'Rows to return (default 10, max 50).' },
        skip: { type: 'integer', description: 'Rows to skip (paging).' },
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
      if (!String(args.search ?? '').trim()) {
        throw new DvError('search 不能为空。', { code: 'bad-args', hint: '给一个词，例如 "Contoso invoice"。' })
      }
      const top = Math.min(Math.max(Number(args.top) || 10, 1), 50)
      const body = { search: args.search, top }
      if (args.entities) {
        body.entities = String(args.entities).split(',').map((name) => name.trim()).filter(Boolean)
      }
      if (args.filter) body.filter = args.filter
      if (args.orderby) body.orderby = args.orderby
      if (args.skip) body.skip = Math.max(0, Number(args.skip))

      const response = await runtime.gateway.request(key, env, {
        api: 'search/v1.0',
        method: 'POST',
        path: 'query',
        body,
        capability: 'data.read',
        signal: exec?.signal,
        tool: 'dv_search',
      })
      const payload = response?.data ?? {}
      const rows = Array.isArray(payload.value) ? payload.value : Array.isArray(payload) ? payload : []
      const count = payload['@odata.count'] ?? payload.count ?? rows.length
      if (rows.length === 0) {
        return textOut(`没有命中：${args.search}${args.entities ? `（范围 ${args.entities}）` : ''}。`)
      }
      return textOut([
        `命中 ${count} 条（显示 ${rows.length} 条）：`,
        table(rows.map((row) => ({
          entity: entityOf(row),
          score: typeof row['@search.score'] === 'number' ? row['@search.score'].toFixed(2) : '',
          name: primaryName(row),
          id: recordId(row),
        })), [
          { key: 'entity', label: '表' },
          { key: 'score', label: '分数' },
          { key: 'name', label: '名称' },
          { key: 'id', label: 'id' },
        ]),
      ].join('\n'))
    },
  })
}
