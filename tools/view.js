/**
 * `dv_view` — create, edit and delete system views (`savedqueries`).
 *
 * Views are rows in `savedqueries`: `fetchxml` decides the data, `layoutxml`
 * decides the grid columns. Two behaviours were verified against a real org
 * before this tool was written:
 *
 * - `PATCH savedqueries(id)` accepts a new `layoutxml`/`fetchxml`, but the row
 *   read back immediately afterwards still shows the old definition (the read is
 *   served from the platform cache) and the PATCH echo is stale too. Publishing
 *   the entity is what refreshes both the UI and the read path.
 * - `PUT` is refused (`Operation not supported on savedquery`), so edits are
 *   partial PATCHes. Scoped publish XML of the form
 *   `<entity><savedqueries><savedquery>id</savedquery></savedqueries></entity>`
 *   fails with 0x80041102 (the parser wants a name on `<entity>`); publishing
 *   the whole entity is accepted and is what this tool sends.
 *
 * Column names are validated against the entity's metadata before anything is
 * written: a view that references a column the table does not have is not a 400
 * the platform likes to explain.
 */
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'
import { applyViewQuery } from '../lib/view-fetch.js'

const ACTIONS = ['create', 'update', 'delete']
const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))
const esc = (value) => String(value).replace(/'/g, "''")
const xmlEsc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function cellsOf(layoutXml) {
  const names = []
  for (const match of String(layoutXml ?? '').matchAll(/<cell\s+name="([^"]+)"/g)) names.push(match[1])
  return names
}

function fetchAttrsOf(fetchXml) {
  const names = []
  for (const match of String(fetchXml ?? '').matchAll(/<attribute\s+name="([^"]+)"/g)) names.push(match[1])
  return names
}

function buildFetch(entity, columns, primaryId, primaryName) {
  const attrs = [primaryId, primaryName, ...columns.filter((column) => column !== primaryName && column !== primaryId)]
  const unique = [...new Set(attrs)].map((column) => `<attribute name="${xmlEsc(column)}" />`).join('')
  return `<fetch version="1.0" mapping="logical" output-format="xml-platform" distinct="false"><entity name="${xmlEsc(entity)}">${unique}<order attribute="${xmlEsc(primaryName)}" descending="false" /><filter type="and"><condition attribute="statecode" operator="eq" value="0" /></filter></entity></fetch>`
}

function buildLayout(entity, columns, objectTypeCode, primaryId, primaryName) {
  const list = [primaryName, ...columns.filter((column) => column !== primaryName && column !== primaryId)]
  const unique = [...new Set(list)]
  const cells = unique.map((column) => `<cell name="${xmlEsc(column)}" width="${column === primaryName ? 300 : 150}" />`).join('')
  return `<grid name="resultset" object="${objectTypeCode}" jump="${xmlEsc(primaryName)}" select="1" icon="1" preview="1"><row name="result" id="${xmlEsc(primaryId)}">${cells}</row></grid>`
}

function addCells(layoutXml, add, primaryName) {
  const present = new Set(cellsOf(layoutXml))
  const inserted = []
  let xml = layoutXml
  const cells = add.filter((column) => !present.has(column)).map((column) => {
    inserted.push(column)
    return `<cell name="${xmlEsc(column)}" width="${column === primaryName ? 300 : 150}" />`
  }).join('')
  if (cells) xml = xml.replace(/<\/row>/, `${cells}</row>`)
  return { xml, inserted }
}

function removeCells(layoutXml, remove) {
  let xml = layoutXml
  const removed = []
  for (const column of remove) {
    const pattern = new RegExp(`<cell\\s+name="${column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`, 'g')
    if (pattern.test(xml)) {
      xml = xml.replace(pattern, '')
      removed.push(column)
    }
  }
  return { xml, removed }
}

function editFetch(fetchXml, add, remove, keep) {
  const xml = String(fetchXml ?? '')
  // Only the ROOT entity's attribute list is ours to edit: a fetchxml view can
  // carry link-entity joins, and deleting "name" from one of those would change
  // the join, not the view's columns.
  const entityStart = xml.indexOf('<entity')
  const entityEnd = entityStart >= 0 ? xml.indexOf('</entity>', entityStart) : -1
  if (entityStart < 0 || entityEnd < 0) return xml
  const head = xml.slice(0, entityEnd)
  const tail = xml.slice(entityEnd)

  const present = new Set(fetchAttrsOf(head))
  const extra = add.filter((column) => !present.has(column) && !keep.includes(column))
  let nextHead = head
  if (extra.length) nextHead += extra.map((column) => `<attribute name="${xmlEsc(column)}" />`).join('')
  for (const column of remove) {
    if (keep.includes(column)) continue
    const pattern = new RegExp(`<attribute\\s+name="${column.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*/>`, 'g')
    nextHead = nextHead.replace(pattern, '')
  }
  return nextHead + tail
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_view',
    description:
      'Create, edit (rename, add/remove columns) or delete system views. Views are `savedqueries`: changes only '
      + 'appear after publishing, so `publish` defaults to true. Creating and editing needs `metadata.write`, '
      + 'publishing needs `solution.write`. Read the table first with dv_metadata_read so column names are real.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'create / update / delete.' },
        entity: { type: 'string', description: 'Table logical name, e.g. account (required for create and for name lookups).' },
        name: { type: 'string', description: 'View name: required for create, used to find the view for update/delete.' },
        id: { type: 'string', description: 'savedqueryid GUID (overrides entity+name lookup).' },
        columns: { type: 'array', items: { type: 'string' }, description: 'For create: grid columns, primary name always included.' },
        add: { type: 'array', items: { type: 'string' }, description: 'For update: columns to add.' },
        remove: { type: 'array', items: { type: 'string' }, description: 'For update: columns to remove.' },
        rename: { type: 'string', description: 'For update: new view name.' },
        filter: { type: 'string', description: 'For update: OData filter replacing the view filter (`field op value` joined by and/or; no functions).' },
        orderby: { type: 'string', description: 'For update: comma-separated sort columns, `field` or `field desc`, replacing the view order.' },
        publish: { type: 'boolean', description: 'Publish after the change (default true; false leaves it unpublished).' },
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
      const signal = exec?.signal
      const tool = 'dv_view'
      const publish = args.publish !== false

      const metadata = async (entity) => {
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `EntityDefinitions(LogicalName='${esc(entity)}')`,
          query: { $select: 'LogicalName,ObjectTypeCode,PrimaryIdAttribute,PrimaryNameAttribute,EntitySetName' },
          capability: 'metadata.read',
          signal,
          tool,
        })
        const row = response?.data
        if (!row?.LogicalName) {
          throw new DvError(`找不到表：${entity}`, { code: 'entity-not-found', hint: '先用 dv_metadata_read entities 确认真实逻辑名。' })
        }
        return row
      }

      const attributesOf = async (entity) => {
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `EntityDefinitions(LogicalName='${esc(entity)}')/Attributes`,
          query: { $select: 'LogicalName' },
          capability: 'metadata.read',
          signal,
          tool,
        })
        return new Set((response?.data?.value ?? []).map((row) => String(row.LogicalName).toLowerCase()))
      }

      const assertColumns = async (entity, columns, label) => {
        if (!columns.length) return
        const known = await attributesOf(entity)
        const unknown = columns.filter((column) => !known.has(column.toLowerCase()))
        if (unknown.length) {
          throw new DvError(`${label}不是 ${entity} 的列：${unknown.join(', ')}`, {
            code: 'unknown-column',
            hint: '用 dv_metadata_read attributes 读真实列名（LogicalName 小写）。',
          })
        }
      }

      const publishEntity = async (entity) => {
        assertCapability(config.policy, key, 'solution.write')
        const xml = `<importexportxml><entities><entity>${xmlEsc(entity)}</entity></entities></importexportxml>`
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'PublishXml',
          body: { ParameterXml: xml },
          capability: 'solution.write',
          signal,
          tool,
        })
      }

      const findView = async () => {
        if (args.id) {
          if (!isGuid(args.id)) throw new DvError('id 不是 GUID。', { code: 'bad-args' })
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: `savedqueries(${args.id})`,
            query: { $select: 'savedqueryid,name,returnedtypecode,layoutxml,fetchxml' },
            capability: 'metadata.read',
            signal,
            tool,
          })
          return response?.data
        }
        if (!args.entity || !args.name) throw new DvError('需要 id，或 entity + name。', { code: 'bad-args' })
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'savedqueries',
          query: {
            $filter: `name eq '${esc(args.name)}' and returnedtypecode eq '${esc(args.entity)}'`,
            $select: 'savedqueryid,name,returnedtypecode,layoutxml,fetchxml',
            $top: 2,
          },
          capability: 'metadata.read',
          signal,
          tool,
        })
        const rows = response?.data?.value ?? []
        if (!rows.length) {
          throw new DvError(`找不到视图「${args.name}」（表 ${args.entity}）。`, {
            code: 'view-not-found',
            hint: '用 dv_query view=<名字> 或先读 savedqueries 确认名字。',
          })
        }
        if (rows.length > 1) {
          throw new DvError(`视图名不唯一：${args.name}`, { code: 'ambiguous-view', hint: '改用 id 指定视图。' })
        }
        return rows[0]
      }

      if (args.action === 'create') {
        if (!args.entity || !args.name) throw new DvError('create 需要 entity 和 name。', { code: 'bad-args' })
        const columns = (args.columns ?? []).map(String)
        assertCapability(config.policy, key, 'metadata.write')
        assertCapability(config.policy, key, 'metadata.read')
        const row = await metadata(args.entity)
        await assertColumns(args.entity, columns, '列')
        const clean = columns
        const fetchxml = buildFetch(row.LogicalName, clean, row.PrimaryIdAttribute, row.PrimaryNameAttribute)
        const layoutxml = buildLayout(row.LogicalName, clean, row.ObjectTypeCode, row.PrimaryIdAttribute, row.PrimaryNameAttribute)

        if (publish) assertCapability(config.policy, key, 'solution.write')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '新建视图',
          question: `在 ${row.LogicalName} 上新建视图「${args.name}」？`,
          detail: `环境：${key}（${env.url}）\n列：${[row.PrimaryNameAttribute, ...clean.filter((c) => c !== row.PrimaryNameAttribute)].join(', ')}\n发布：${publish ? '是' : '否'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未创建视图。')

        const created = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'savedqueries',
          body: {
            name: args.name,
            returnedtypecode: row.LogicalName,
            querytype: 0,
            fetchxml,
            layoutxml,
            isdefault: false,
            isquickfindquery: false,
            isuserdefined: true,
          },
          // Without this the platform answers 204 and the new id never reaches
          // the caller; the gateway does not add it globally because most writes
          // only need the status.
          headers: { Prefer: 'return=representation' },
          capability: 'metadata.write',
          signal,
          tool,
        })
        let id = created?.data?.savedqueryid
        if (!id) {
          // 204 body-less create: ask for the row we just made rather than
          // reporting "id undefined" to the person.
          const found = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'savedqueries',
            query: {
              $filter: `name eq '${esc(args.name)}' and returnedtypecode eq '${esc(row.LogicalName)}'`,
              $select: 'savedqueryid',
              $top: 1,
            },
            capability: 'metadata.read',
            signal,
            tool,
          })
          id = found?.data?.value?.[0]?.savedqueryid
        }
        if (publish) await publishEntity(row.LogicalName)
        return textOut(`已创建视图「${args.name}」（${row.LogicalName}，id ${id ?? '未读到'}）${publish ? '并已发布' : '（未发布）'}。\n列：${[row.PrimaryNameAttribute, ...clean.filter((c) => c !== row.PrimaryNameAttribute)].join(', ')}`)
      }

      if (args.action === 'update') {
        assertCapability(config.policy, key, 'metadata.write')
        const view = await findView()
        if (!view?.savedqueryid) throw new DvError('读不到视图定义。', { code: 'view-not-found' })
        const entity = view.returnedtypecode
        const row = await metadata(entity)
        const add = [...new Set((args.add ?? []).map(String))]
        const remove = [...new Set((args.remove ?? []).map(String))]
        const overlap = add.filter((column) => remove.includes(column))
        if (overlap.length) throw new DvError(`同一列不能既加又删：${overlap.join(', ')}`, { code: 'bad-args' })
        await assertColumns(entity, [...add, ...remove], '列')

        let layoutxml = String(view.layoutxml ?? '')
        if (!/<row[\s>]/.test(layoutxml)) {
          throw new DvError(`视图「${view.name}」的 layoutxml 没有 row（可能是个人视图），无法编辑。`, { code: 'bad-view' })
        }
        const keep = [row.PrimaryIdAttribute, row.PrimaryNameAttribute]
        const added = addCells(layoutxml, add, row.PrimaryNameAttribute)
        layoutxml = added.xml
        const removed = removeCells(layoutxml, remove)
        layoutxml = removed.xml
        let fetchxml = editFetch(view.fetchxml, added.inserted, [], keep)
        if (removed.removed.length) fetchxml = editFetch(fetchxml, [], removed.removed, keep)
        // Filter/order edits rewrite the root entity of the same fetchxml the
        // column edit just touched, so both changes land in one PATCH.
        if (args.filter || args.orderby) {
          try {
            fetchxml = applyViewQuery(fetchxml, { filter: args.filter, orderby: args.orderby, entity })
          } catch (error) {
            throw new DvError(error.message, { code: 'bad-filter' })
          }
        }

        const changes = []
        if (args.rename && args.rename !== view.name) changes.push(`改名 → ${args.rename}`)
        if (added.inserted.length) changes.push(`+${added.inserted.join(', ')}`)
        if (removed.removed.length) changes.push(`-${removed.removed.join(', ')}`)
        if (args.filter) changes.push(`过滤 → ${args.filter}`)
        if (args.orderby) changes.push(`排序 → ${args.orderby}`)
        if (!changes.length) return textOut(`视图「${view.name}」没有需要修改的内容。`)

        if (publish) assertCapability(config.policy, key, 'solution.write')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '修改视图',
          question: `修改视图「${view.name}」（${entity}）？`,
          detail: `环境：${key}（${env.url}）\n${changes.join('\n')}\n发布：${publish ? '是' : '否'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未修改视图。')

        const body = { layoutxml, fetchxml }
        if (args.rename) body.name = args.rename
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `savedqueries(${view.savedqueryid})`,
          body,
          capability: 'metadata.write',
          signal,
          tool,
        })
        if (publish) await publishEntity(entity)

        // Read back after publish: the pre-publish read is cached and would show
        // the old definition even though the PATCH went through.
        let finalName = args.rename ?? view.name
        let finalColumns = cellsOf(layoutxml)
        try {
          const fresh = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: `savedqueries(${view.savedqueryid})`,
            query: { $select: 'name,layoutxml' },
            capability: 'metadata.read',
            signal,
            tool,
          })
          finalName = fresh?.data?.name ?? finalName
          finalColumns = cellsOf(fresh?.data?.layoutxml)
        } catch {
          // verification is a nicety; the change itself already succeeded
        }
        return textOut(`已修改视图「${finalName}」${publish ? '并已发布' : '（未发布，界面上看不到变化）'}。\n${changes.join('\n')}\n当前列：${finalColumns.join(', ')}`)
      }

      if (args.action === 'delete') {
        assertCapability(config.policy, key, 'metadata.write')
        const view = await findView()
        if (!view?.savedqueryid) throw new DvError('读不到视图定义。', { code: 'view-not-found' })
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '删除视图',
          question: `删除视图「${view.name}」（${view.returnedtypecode}）？`,
          detail: `环境：${key}（${env.url}）\n删除后不可恢复；个人视图不受影响。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未删除视图。')
        await runtime.gateway.request(key, env, {
          method: 'DELETE',
          path: `savedqueries(${view.savedqueryid})`,
          capability: 'metadata.write',
          signal,
          tool,
        })
        if (publish) await publishEntity(view.returnedtypecode)
        return textOut(`已删除视图「${view.name}」${publish ? '并已发布' : '（未发布：刷新缓存前界面上可能仍能看到）'}。`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}
