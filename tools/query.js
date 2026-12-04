/**
 * `dv_query` — the read side of business data.
 *
 * count and group answer "how much" before anyone writes; sample and query
 * return rows; view runs a saved view's own FetchXML; fetchxml is the escape
 * hatch for aggregates the OData surface does not express. Every read is gated
 * by `data.read` for the environment.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertRecordKey, json, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['count', 'group', 'sample', 'query', 'fetchxml']

function setOf(entity) {
  const name = assertEntityName(entity)
  return /s$/i.test(name) ? name : `${name}s`
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_query',
    description:
      'Read business records: count rows, group counts by a field, sample rows, query by select/orderby/expand, '
      + 'fetch one record by key, or run FetchXML. Read-only and needs `data.read` for that environment. '
      + 'Use dv_metadata_read for table structure and dv_write for changes.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to read.' },
        entity: { type: 'string', description: 'Entity logical name (account) or collection name (accounts).' },
        filter: { type: 'string', description: 'OData $filter without the $filter= prefix, e.g. "statecode eq 0".' },
        field: { type: 'string', description: 'For group: column to group by.' },
        select: { type: 'string', description: 'Comma-separated columns.' },
        orderby: { type: 'string', description: 'e.g. "modifiedon desc".' },
        expand: { type: 'string', description: 'OData $expand, e.g. "primarycontactid($select=fullname)".' },
        id: { type: 'string', description: 'For query: GUID or alternate-key literal such as contoso_code=\'001\'.' },
        fetchxml: { type: 'string', description: 'For action=fetchxml: the FilterXML document.' },
        view: { type: 'string', description: 'Saved view name or GUID; runs the view\'s FetchXML (overrides other filters).' },
        page: { type: 'string', description: 'For query: the「下一页」link returned by a previous call. Fetch it as-is; it already carries filter/select/orderby.' },
        top: { type: 'integer', description: 'Rows to return (default 25, max 500).' },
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
      const set = setOf(args.entity)
      const top = Math.max(1, Math.min(Number(args.top ?? 25) || 25, 500))
      const signal = exec?.signal

      if (args.action === 'count') {
        const count = await runtime.gateway.count(key, env, set, {
          query: args.filter ? { $filter: args.filter } : undefined,
          signal,
          tool: 'dv_query',
        })
        return textOut(`${set}: ${count} 条${args.filter ? `（filter: ${args.filter}）` : ''}`)
      }

      if (args.action === 'group') {
        if (!args.field) {
          throw new DvError('group 需要 field。', { code: 'bad-args', hint: '例如 field=contoso_taxcategory。' })
        }
        const { value, truncated } = await runtime.gateway.getAll(key, env, set, {
          query: {
            $apply: `groupby((${args.field}),aggregate($count as count))`,
            $top: String(Math.min(top, 500)),
            ...(args.filter ? { $filter: args.filter } : {}),
          },
          maxRecords: 500,
          signal,
          tool: 'dv_query',
        })
        const rows = value.map((row) => ({ value: row[args.field], count: row.count }))
        return textOut(`${table(rows, [{ key: 'value', label: args.field }, { key: 'count', label: 'count' }])}${truncated ? '\n（已截断）' : ''}`)
      }

      if (args.action === 'sample') {
        const { value, truncated } = await runtime.gateway.getAll(key, env, set, {
          query: {
            ...(args.filter ? { $filter: args.filter } : {}),
            ...(args.select ? { $select: args.select } : {}),
          },
          maxRecords: Math.min(top, 100),
          signal,
          tool: 'dv_query',
        })
        return textOut(`${value.length} 条（最多 ${Math.min(top, 100)}）${truncated ? '（已截断）' : ''}\n${json(value)}`)
      }

      if (args.action === 'fetchxml') {
        if (!args.fetchxml || !String(args.fetchxml).includes('<fetch')) {
          throw new DvError('fetchxml 需要 <fetch> 文档。', { code: 'bad-args', hint: '传入完整 <fetch>…</fetch>。' })
        }
        const { value, truncated } = await runtime.gateway.getAll(key, env, set, {
          query: { fetchXml: String(args.fetchxml) },
          maxRecords: Math.min(top, 500),
          signal,
          tool: 'dv_query',
        })
        return textOut(`${value.length} 条${truncated ? '（已截断）' : ''}\n${json(value)}`)
      }

      // A saved view is the org's own FetchXML: run it instead of guessing filters.
      if (args.view) {
        const viewRef = String(args.view)
        const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(viewRef)
        let row
        if (byId) {
          const response = await runtime.gateway.request(key, env, {
            path: `savedqueries(${assertRecordKey(viewRef)})`,
            query: { $select: 'name,fetchxml,returnedtypecode' },
            capability: 'data.read',
            signal,
            tool: 'dv_query',
          })
          row = response.data
        } else {
          const response = await runtime.gateway.request(key, env, {
            path: 'savedqueries',
            query: {
              $filter: `name eq '${viewRef.replace(/'/g, "''")}' and returnedtypecode eq '${assertEntityName(args.entity)}'`,
              $select: 'name,fetchxml,returnedtypecode',
              $top: '2',
            },
            capability: 'data.read',
            signal,
            tool: 'dv_query',
          })
          row = response.data?.value?.[0]
        }
        if (!row) {
          throw new DvError(`没找到视图：${viewRef}（entity=${args.entity}）。`, {
            code: 'not-found',
            hint: '视图名要完全一致；也可以直接传视图 GUID。先用 dv_query query 读 savedqueries 列表。',
          })
        }
        const { value, truncated } = await runtime.gateway.getAll(key, env, set, {
          query: { fetchXml: row.fetchxml },
          maxRecords: Math.min(top, 500),
          signal,
          tool: 'dv_query',
        })
        return textOut(`视图「${row.name}」：${value.length} 条${truncated ? '（已截断）' : ''}\n${json(value)}`)
      }

      // Continuation: fetch the page behind a link returned earlier.
      if (args.action === 'query' && args.page) {
        const page = await runtime.gateway.getPage(key, env, args.page, {
          maxRecords: top,
          signal,
          tool: 'dv_query',
        })
        return textOut(
          `${page.value.length} 条${page.nextLink ? '' : '（最后一页）'}\n${json(page.value)}`
          + `${page.nextLink ? `\n下一页：${page.nextLink}` : ''}`,
        )
      }

      // query: one record by key, or a filtered/ordered page.
      if (args.id) {
        const recordKey = assertRecordKey(args.id)
        const response = await runtime.gateway.request(key, env, {
          path: `${set}(${recordKey})`,
          query: {
            ...(args.select ? { $select: args.select } : {}),
            ...(args.expand ? { $expand: args.expand } : {}),
          },
          capability: 'data.read',
          signal,
          tool: 'dv_query',
        })
        return textOut(json(response.data))
      }

      const { value, truncated, nextLink } = await runtime.gateway.getAll(key, env, set, {
        query: {
          ...(args.select ? { $select: args.select } : {}),
          ...(args.filter ? { $filter: args.filter } : {}),
          ...(args.orderby ? { $orderby: args.orderby } : {}),
          ...(args.expand ? { $expand: args.expand } : {}),
        },
        maxRecords: top,
        signal,
        tool: 'dv_query',
      })
      return textOut(
        `${value.length} 条${truncated ? '（已截断）' : ''}\n${json(value)}`
        + `${nextLink ? `\n下一页：${nextLink}` : ''}`,
      )
    },
  })
}
