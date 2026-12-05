/**
 * `dv_query` — the read side of business data.
 *
 * count and group answer "how much" before anyone writes; sample and query
 * return rows; view runs a saved view's own FetchXML; fetchxml is the escape
 * hatch for aggregates the OData surface does not express. Every read is gated
 * by `data.read` for the environment.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertIdentifier, assertRecordKey, json, listJson, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'
import { resolveEntityInfo, resolveEntitySet } from '../lib/entity-set.js'

const ACTIONS = ['count', 'group', 'sample', 'query', 'fetchxml']

// Columns whose value is a document blob: selecting them in a list response is
// both huge and (for file/image columns) rejected with 0x80060888. Name the
// problem here instead of forwarding the platform error.
const FILE_COLUMNS = new Set(['documentbody', 'entityimage', 'sharepointdocumentlocation', 'document'])

/**
 * Verify a column list before sending it.
 *
 * Dataverse answers an unknown column with `0x80060888 Could not find a
 * property named 'x' on type 'Microsoft.Dynamics.CRM.account'`, which reads
 * like a broken query rather than a typo. Check the names against the table's
 * metadata first and say which ones are unknown, and route file/attachment
 * columns to the tool that actually returns them.
 */
/**
 * Turn whatever the caller named (logical name or collection name) into the
 * logical name that attribute metadata is addressed by.
 */
async function logicalNameFor(runtime, key, env, entity, signal) {
  // Shared, cached resolution: it addresses the table by key instead of
  // filtering EntityDefinitions, which some deployments reject.
  try {
    const info = await resolveEntityInfo(runtime, key, env, entity, { signal, tool: 'dv_query' })
    return info.logical
  } catch {
    throw new DvError(`没找到表：${entity}`, {
      code: 'entity-not-found',
      hint: '用逻辑名（account）或集合名（accounts）；先用 dv_metadata_read entities 确认。',
    })
  }
}

async function verifyColumns(runtime, key, env, entity, select, signal) {
  if (!select) return undefined
  const wanted = String(select).split(',').map((item) => item.trim()).filter(Boolean)
  const columns = wanted.filter((item) => !item.includes('/') && !item.includes('('))
  const logical = await logicalNameFor(runtime, key, env, entity, signal)
  const response = await runtime.gateway.request(key, env, {
    path: `EntityDefinitions(LogicalName='${logical.replace(/'/g, "''")}')/Attributes`,
    query: { $select: 'LogicalName' },
    capability: 'metadata.read',
    signal,
    tool: 'dv_query',
  })
  const known = new Set((response.data?.value ?? []).map((row) => String(row.LogicalName).toLowerCase()))
  const unknown = columns.filter((item) => !known.has(item.toLowerCase()))
  const files = columns.filter((item) => FILE_COLUMNS.has(item.toLowerCase()))
  if (files.length > 0) {
    throw new DvError(`不能直接查询文件/图片列：${files.join(', ')}`, {
      code: 'file-column',
      hint: '文档内容用 dv_attachment action=download；文件/图片列的值需要单独读取。',
    })
  }
  if (unknown.length > 0) {
    throw new DvError(`表 ${entity} 没有这些列：${unknown.join(', ')}`, {
      code: 'column-not-found',
      hint: '先用 dv_metadata_read attributes 查列的逻辑名（大小写敏感，逻辑名通常是小写）。',
    })
  }
  return wanted.join(',')
}

/**
 * Default projection for sample.
 *
 * Selecting everything turns a "show me a few rows" call into a 30–50 column
 * wall (and any blob column fails outright). Show the primary key plus a small
 * readable slice; notes get their meaningful columns instead.
 */
async function sampleColumns(runtime, key, env, entity, signal) {
  const lower = String(entity).toLowerCase()
  if (lower === 'annotation' || lower === 'annotations' || lower === 'note') {
    return 'subject,notetext,filename,mimetype,createdon'
  }
  const logical = await logicalNameFor(runtime, key, env, entity, signal)
  const response = await runtime.gateway.request(key, env, {
    path: `EntityDefinitions(LogicalName='${logical.replace(/'/g, "''")}')`,
    query: { $select: 'PrimaryIdAttribute,PrimaryNameAttribute' },
    capability: 'metadata.read',
    signal,
    tool: 'dv_query',
  })
  const primaryId = response.data?.PrimaryIdAttribute
  const primaryName = response.data?.PrimaryNameAttribute
  const attributes = await runtime.gateway.request(key, env, {
    path: `EntityDefinitions(LogicalName='${logical.replace(/'/g, "''")}')/Attributes`,
    query: { $select: 'LogicalName,AttributeType', $filter: 'AttributeType ne Microsoft.Dynamics.CRM.ImageAttributeMetadata' },
    capability: 'metadata.read',
    signal,
    tool: 'dv_query',
  })
  const candidates = (attributes.data?.value ?? [])
    .map((row) => String(row.LogicalName))
    .filter((name) => name !== primaryId && name !== primaryName && !FILE_COLUMNS.has(name.toLowerCase()) && !name.startsWith('entityimage'))
  const columns = [primaryId, primaryName, ...candidates].filter(Boolean)
  return [...new Set(columns)].slice(0, 8).join(',')
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_query',
    description:
      'Read business records: count rows, group counts by a field, sample rows, query by select/orderby/expand, '
      + 'fetch one record by key, or run FetchXML. Read-only and needs `data.read` for that environment; '
      + 'resolving the entity set also reads `metadata.read`. '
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
      detail: { type: 'string', enum: ['summary', 'full'], description: 'Row detail: summary (first 10 + total) or full (default summary).' },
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
      const set = await resolveEntitySet(runtime, key, env, args.entity, { signal: exec?.signal, tool: 'dv_query' })
      const top = Math.max(1, Math.min(Number(args.top ?? 25) || 25, 500))
      const signal = exec?.signal
      // Default keeps row echoes small: first rows + total, full on request.
      const detail = args.detail ?? 'summary'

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
        const field = assertIdentifier(args.field, 'field')
        const { value, truncated } = await runtime.gateway.getAll(key, env, set, {
          query: {
            $apply: `groupby((${field}),aggregate($count as count))`,
            $top: String(Math.min(top, 500)),
            ...(args.filter ? { $filter: args.filter } : {}),
          },
          maxRecords: 500,
          signal,
          tool: 'dv_query',
        })
        const rows = value.map((row) => ({ value: row[field], count: row.count }))
        return textOut(`${table(rows, [{ key: 'value', label: field }, { key: 'count', label: 'count' }])}${truncated ? '\n（已截断）' : ''}`)
      }

      if (args.action === 'sample') {
        const select = args.select
          ? await verifyColumns(runtime, key, env, args.entity, args.select, signal)
          : await sampleColumns(runtime, key, env, args.entity, signal)
        const { value, truncated } = await runtime.gateway.getAll(key, env, set, {
          query: {
            $select: select,
            ...(args.filter ? { $filter: args.filter } : {}),
          },
          maxRecords: Math.min(top, 100),
          signal,
          tool: 'dv_query',
        })
        return textOut(`${value.length} 条（最多 ${Math.min(top, 100)}，列：${select}）${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`)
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
        return textOut(`${value.length} 条${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`)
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
        return textOut(`视图「${row.name}」：${value.length} 条${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`)
      }

      // Continuation: fetch the page behind a link returned earlier.
      if (args.action === 'query' && args.page) {
        const page = await runtime.gateway.getPage(key, env, args.page, {
          maxRecords: top,
          signal,
          tool: 'dv_query',
        })
        const notes = []
        if (page.remainingInPage > 0) {
          notes.push(
            `本页共 ${page.pageSize} 行，按本次上限只返回前 ${page.value.length} 行；剩余 ${page.remainingInPage} 行无法从「下一页」取回（下一页从本页之后开始），请加大 top 或缩小 select 后重取整页。`,
          )
        }
        if (!page.nextLink) notes.push('这是最后一页。')
        return textOut(
          `${page.value.length} 条\n${listJson(page.value, { detail })}`
          + (page.nextLink ? `\n下一页：${page.nextLink}` : '')
          + (notes.length ? `\n${notes.join('\n')}` : ''),
        )
      }

      // query: one record by key, or a filtered/ordered page.
      if (args.id) {
        const recordKey = assertRecordKey(args.id)
        const response = await runtime.gateway.request(key, env, {
          path: `${set}(${recordKey})`,
          query: {
            ...(args.select ? { $select: await verifyColumns(runtime, key, env, args.entity, args.select, signal) } : {}),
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
          ...(args.select ? { $select: await verifyColumns(runtime, key, env, args.entity, args.select, signal) } : {}),
          ...(args.filter ? { $filter: args.filter } : {}),
          ...(args.orderby ? { $orderby: args.orderby } : {}),
          ...(args.expand ? { $expand: args.expand } : {}),
        },
        maxRecords: top,
        signal,
        tool: 'dv_query',
      })
      return textOut(
        `${value.length} 条${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`
        + `${nextLink ? `\n下一页：${nextLink}` : ''}`,
      )
    },
  })
}
