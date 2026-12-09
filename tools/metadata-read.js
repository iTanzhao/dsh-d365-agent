/**
 * `dv_metadata_read` — the structure queries.
 *
 * One tool, a fixed resource catalogue: tables, columns, forms, views, option
 * sets, relationships, keys, custom APIs, sitemaps. Reads use `metadata.read`
 * (granted by default); the catalogue is fixed so a query cannot be turned
 * into arbitrary URL construction.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertIdentifier, firstLine, json, listJson } from '../lib/format.js'
import { attributeIndex, nearestNames, withPropertyHints } from '../lib/property-names.js'
import { textOut } from '../lib/tool-runtime.js'

const RESOURCES = ['entities', 'attributes', 'forms', 'views', 'option_sets', 'relationships', 'keys', 'custom_apis', 'sitemaps', 'dependencies']

/** Component type numbers as solutioncomponent reports them, for dependency answers. */
const COMPONENT_TYPE_NAMES = {
  1: '表', 2: '列', 7: '窗体', 8: '视图', 9: '工作流', 11: '关系', 17: '备用键',
  19: '插件程序集', 20: '插件步骤', 22: '安全角色', 26: '图表', 29: '云流', 60: '系统窗体',
  61: 'Web 资源', 62: '站点地图', 80: '模型驱动应用', 90: '插件类型', 92: '插件步骤', 95: '服务终结点',
}

/**
 * Turn `startswith(LogicalName,'lvo_')` / `contains(...)` / `endswith(...)` into a
 * local case-insensitive matcher.
 *
 * Only the table list supports this: it is one response, so a pattern is cheap
 * there, while every other metadata collection is filtered by the service. Any
 * other filter shape returns undefined and is passed through unchanged.
 */
export function matchPattern(filter) {
  const match = /^\s*(startswith|contains|endswith)\s*\(\s*(LogicalName|EntitySetName|SchemaName)\s*,\s*'([^']*)'\s*\)\s*$/i.exec(String(filter ?? ''))
  if (!match) return undefined
  const [, op, field, raw] = match
  const escaped = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lower = op.toLowerCase()
  const source = lower === 'startswith' ? `^${escaped}` : lower === 'endswith' ? `${escaped}$` : escaped
  return {
    note: `${op}(${field},'${raw}')`,
    test(text) {
      return new RegExp(source, 'i').test(String(text ?? ''))
    },
  }
}

function labelOf(value) {
  const labels = value?.LocalizedLabels ?? []
  const preferred = labels.find((item) => item.LanguageCode === 1033) ?? labels[0]
  return preferred?.Label
}

/**
 * Which language to show.
 *
 * Metadata comes back with every language the organization has. Showing 1033
 * hides the label a Chinese admin actually sees in the UI, so prefer the
 * language the person selected: `D365_AGENT_DISPLAY_LANGUAGE` when set, the
 * configured `displayLanguage`, and only then 1033 (the base language fallback
 * Dataverse itself uses). Returning the label with the chosen language is
 * honest; synthesising a `UserLocalizedLabel` would claim a preference the org
 * does not have.
 */
function display(locale) {
  if (locale) {
    return (value) => {
      const labels = value?.LocalizedLabels ?? []
      return labels.find((item) => item.LanguageCode === locale)?.Label ?? labelOf(value)
    }
  }
  return labelOf
}

/** A one-line note naming the language the display names were resolved in. */
function languageNote(locale) {
  return locale ? `（显示名语言 ${locale}）` : '（显示名按默认语言）'
}

/** The line that tells a caller how to fetch the next page. */
function nextPageNote(link) {
  return link ? `\n\n下一页 read_page: ${link}` : ''
}

/** Replace DisplayName/Label values in a response tree, in place, keeping the raw shape. */
function applyDisplayNames(data, pick) {
  if (!data || typeof data !== 'object') return data
  if (Array.isArray(data)) {
    for (const item of data) applyDisplayNames(item, pick)
    return data
  }
  if (data.DisplayName) data.DisplayName = pick(data.DisplayName)
  if (data.Label) data.Label = pick(data.Label)
  if (data.OptionSet?.Options) applyDisplayNames(data.OptionSet.Options, pick)
  return data
}

function escape(value) {
  return String(value).replace(/'/g, "''")
}

/** Turn `IsCustomizable: { Value: false }` into a boolean a caller can read at a glance. */
function exposeCustomization(rows) {
  for (const row of rows ?? []) {
    if (row?.IsCustomizable !== undefined) {
      row.customizable = Boolean(row.IsCustomizable?.Value ?? row.IsCustomizable)
      delete row.IsCustomizable
    }
    if (row?.IsManaged !== undefined) {
      row.managed = Boolean(row.IsManaged?.Value ?? row.IsManaged)
      delete row.IsManaged
    }
  }
  return rows
}

/**
 * The component a dependency question is about.
 *
 * A bare GUID plus a number is exact but unreadable, so `component=` accepts the
 * three shapes people actually type: `table:account`, `column:account.name`,
 * `webresource:new_/scripts/x.js`. Anything else still works through
 * `componentType` + `componentId`; nothing is guessed.
 */
async function resolveComponentTarget(runtime, key, env, args, { signal } = {}) {
  const spec = String(args.component ?? '').trim()
  if (spec) {
    const [kind, ...rest] = spec.split(':')
    const name = rest.join(':').trim()
    const read = (path, query) => runtime.gateway.request(key, env, {
      path, query, capability: 'metadata.read', signal, tool: 'dv_metadata_read',
    })
    if (kind === 'table' && name) {
      const row = (await read('EntityDefinitions', { $select: 'MetadataId,LogicalName', $filter: `LogicalName eq '${escape(name)}'` })).data?.value?.[0]
      if (!row) throw new DvError(`没找到表：${name}`, { code: 'not-found', hint: '用 dv_metadata_read resource=entities filter="startswith(LogicalName,\'x\')" 找真实名。' })
      return { type: 1, id: row.MetadataId, label: `表 ${row.LogicalName}（componentType 1）` }
    }
    if (kind === 'column' && name.includes('.')) {
      const [entity, attribute] = name.split('.')
      const row = (await read(`EntityDefinitions(LogicalName='${escape(entity)}')/Attributes(LogicalName='${escape(attribute)}')`, { $select: 'MetadataId,LogicalName' })).data
      if (!row?.MetadataId) throw new DvError(`没找到列：${name}`, { code: 'not-found' })
      return { type: 2, id: row.MetadataId, label: `列 ${entity}.${row.LogicalName}（componentType 2）` }
    }
    if (kind === 'webresource' && name) {
      const row = (await read('webresourceset', { $select: 'webresourceid,name', $filter: `name eq '${escape(name)}'` })).data?.value?.[0]
      if (!row) throw new DvError(`没找到 Web 资源：${name}`, { code: 'not-found' })
      return { type: 61, id: row.webresourceid, label: `Web 资源 ${row.name}（componentType 61）` }
    }
    throw new DvError(`component=${spec} 认不出。`, {
      code: 'bad-args',
      hint: '支持 table:<逻辑名>、column:<表>.<列>、webresource:<名>；其它组件用 componentType + componentId。',
    })
  }
  const type = Number(args.componentType)
  const id = String(args.componentId ?? '').trim()
  if (!Number.isInteger(type) || type <= 0 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new DvError('dependencies 需要 component=… 或 componentType + componentId。', {
      code: 'bad-args',
      hint: 'componentType 用解决方案组件的数字类型（1 表、2 列、61 Web 资源…）。',
    })
  }
  return { type, id, label: `${COMPONENT_TYPE_NAMES[type] ?? `组件`} ${id}（componentType ${type}）` }
}

/** Dependencies are node ids in the platform payload; resolve them to type + name. */
async function describeDependencies(runtime, key, env, rows, { signal } = {}) {
  const nodeIds = new Map()
  const lines = []
  for (const row of rows) {
    const dependent = row.dependentcomponentnodeid ?? row.DependentComponentNodeId
    const required = row.requiredcomponentnodeid ?? row.RequiredComponentNodeId
    const dependencyType = row.dependencytype ?? row.DependencyType
    const pair = [`dependentcomponentnodeid=${dependent}`, `requiredcomponentnodeid=${required}`]
    lines.push({ dependent, required, dependencyType, raw: pair })
    if (dependent) nodeIds.set(String(dependent), undefined)
    if (required) nodeIds.set(String(required), undefined)
  }
  for (const nodeId of nodeIds.keys()) {
    try {
      const row = (await runtime.gateway.request(key, env, {
        path: `dependencynodes(${nodeId})`,
        query: { $select: 'componenttype,objectid' },
        capability: 'metadata.read',
        signal,
        tool: 'dv_metadata_read',
      })).data
      nodeIds.set(nodeId, row ?? null)
    } catch {
      nodeIds.set(nodeId, null)
    }
  }
  const describe = (nodeId) => {
    const node = nodeId ? nodeIds.get(String(nodeId)) : undefined
    if (!node) return nodeId ? `节点 ${nodeId}` : '（无）'
    const type = Number(node.componenttype)
    return `${COMPONENT_TYPE_NAMES[type] ?? `类型 ${type}`} ${node.objectid}`
  }
  const table = (list) => list.map((line, index) => `${index + 1}. ${line}`).join('\n')
  return lines.length === 0
    ? '（没有依赖：平台口径下可以直接删除）'
    : table(lines.map((line) => `依赖方：${describe(line.dependent)} ← 被依赖：${describe(line.required)}（dependencyType ${line.dependencyType ?? '?'}）`))
}

export function register(ctx, runtime) {
  return ctx.tools.register(withPropertyHints({
    name: 'dv_metadata_read',
    description:
      'Read table structure: entities, attributes (with cast for type-specific properties), forms, views, option sets, '
      + 'relationships, keys, custom APIs, sitemaps. Needs `metadata.read` (default on). '
      + 'Use it before any metadata write and before guessing a column name.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['resource'],
      properties: {
        resource: { type: 'string', enum: RESOURCES, description: 'What to read.' },
        entity: { type: 'string', description: 'Table logical name; required for attributes/forms/views/relationships/keys.' },
        name: { type: 'string', description: 'Exact logical name for entities / option_sets / one attribute.' },
        component: { type: 'string', description: 'For dependencies: table:<logical>, column:<table>.<column>, or webresource:<name>.' },
        componentType: { type: 'number', description: 'For dependencies: numeric solution-component type (1 table, 2 column, 61 web resource…).' },
        componentId: { type: 'string', description: 'For dependencies: component GUID (used with componentType).' },
        attribute: { type: 'string', description: 'For option_sets / attributes: the single column to read (same as name).' },
        cast: { type: 'string', description: 'For attributes: derived metadata, e.g. PicklistAttributeMetadata.' },
        filter: { type: 'string', description: 'OData $filter, e.g. "IsCustomEntity eq true". On resource=entities a pattern is accepted too: startswith(LogicalName,\'lvo_\') — also contains / endswith on LogicalName, EntitySetName or SchemaName.' },
        select: { type: 'string', description: 'Comma-separated properties; defaults per resource.' },
        expand: { type: 'string', description: 'For custom_apis: "params" also lists each API\'s request parameters and response properties.' },
        top: { type: 'integer', description: 'Row cap (default 200).' },
        read_page: { type: 'string', description: 'Continue from the `@odata.nextLink` a previous call returned (do not edit it).' },
        detail: { type: 'string', enum: ['summary', 'full'], description: 'listing detail: summary (first 10 rows + total) or full (default summary).' },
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
      const top = Math.min(Number(args.top ?? 200) || 200, 1000)
      const signal = exec?.signal
      const displayLanguage = Number(process.env.D365_AGENT_DISPLAY_LANGUAGE ?? runtime.config?.displayLanguage ?? 0) || undefined
      const pick = display(displayLanguage)
      // Reading is the same; only the amount echoed back changes. Default keeps
      // the conversation small: first rows plus the real total.
      const detail = args.detail ?? 'summary'
      // Continuation: `@odata.nextLink` from a previous page. Only a link minted
      // by this environment is accepted (checked inside gatePage).
      if (exec?.readPage) {
        const page = await runtime.gateway.getPage(key, env, exec.readPage, {
          capability: 'metadata.read',
          signal,
          tool: 'dv_metadata_read',
        })
        applyDisplayNames(page.value, pick)
        return textOut(`${page.value.length} 行${page.nextLink ? '（还有下一页）' : '（最后一页）'}\n${listJson(page.value, { detail })}${nextPageNote(page.nextLink)}`)
      }
      // Metadata rows answer only equality filters; a `contains` here would come
      // back as a 501 that reads like "this API is disabled", which sends people
      // looking at the wrong problem. Refuse locally with the actual rule. The
      // table list is the exception: `entities` filters that pattern in memory.
      if (args.filter && args.resource !== 'entities' && /\b(contains|startswith|endswith)\s*\(/i.test(args.filter)) {
        throw new DvError('元数据的 $filter 只支持等值（eq），不支持 contains / startswith / endswith。', {
          code: 'metadata-filter-limited',
          hint: '用 name=<精确逻辑名> 查一条，或先不带 filter 列出，再在结果里筛选。',
        })
      }
      const page = (path, query, capability = 'metadata.read') => runtime.gateway.getAll(key, env, path, {
        query: { ...query, $top: String(top) },
        maxRecords: top,
        capability,
        signal,
        tool: 'dv_metadata_read',
      })

      if (args.resource === 'entities') {
        // `EntityDefinitions` answers `eq` only: a `startswith(...)` sent to the
        // service becomes "The query parameter … is not supported", which reads
        // like a broken toolset instead of "here are the tables that match".
        // The full list is one response, so the pattern is applied locally.
        const pattern = args.filter ? matchPattern(args.filter) : undefined
        if (pattern && !args.name) {
          // The pattern is applied here, so the two columns it looks at have to
          // be present even when the caller narrowed $select on its own.
          const fields = String(args.select ?? 'LogicalName,SchemaName,EntitySetName,IsCustomEntity,IsManaged,IsCustomizable')
            .split(',').map((field) => field.trim()).filter(Boolean)
          for (const needed of ['LogicalName', 'EntitySetName']) if (!fields.includes(needed)) fields.push(needed)
          const response = await runtime.gateway.request(key, env, {
            path: 'EntityDefinitions',
            query: { $select: fields.join(',') },
            capability: 'metadata.read',
            signal,
            tool: 'dv_metadata_read',
          })
          const all = response.data?.value ?? []
          const value = all
            .filter((row) => pattern.test(String(row.LogicalName ?? '')) || pattern.test(String(row.EntitySetName ?? '')))
            .slice(0, top)
          applyDisplayNames(value, pick)
          exposeCustomization(value)
          return textOut(`${pattern.note}：${all.length} 张里命中 ${value.length} 张${languageNote(displayLanguage)}\n${listJson(value, { detail })}`)
        }
        const filter = args.name
          ? `LogicalName eq '${escape(args.name)}'`
          : args.filter
        // `EntityDefinitions` supports `$select` / `$filter` only: metadata rows are not
        // paged server-side, so `$top` and `$orderby` are rejected ("query parameter not supported").
        const response = await runtime.gateway.request(key, env, {
          path: 'EntityDefinitions',
          query: {
            $select: args.select ?? 'LogicalName,SchemaName,EntitySetName,IsCustomEntity,IsManaged,IsCustomizable',
            ...(filter ? { $filter: filter } : {}),
          },
          capability: 'metadata.read',
          signal,
          tool: 'dv_metadata_read',
        })
        const value = response.data?.value ?? []
        applyDisplayNames(value, pick)
        exposeCustomization(value)
        return textOut(`${value.length} 张表${languageNote(displayLanguage)}\n${listJson(value, { detail })}`)
      }

      if (args.resource === 'custom_apis') {
        // `customapi` is organization-owned, not bound to one table: asking for
        // an entity here is a caller mistake the tool used to demand. The step
        // property is `allowedcustomprocessingsteptype`; `allowedsteptype` is
        // not a column and made every call a 400.
        const { value, truncated } = await page('customapis', {
          $select: args.select ?? 'customapiid,uniquename,name,displayname,bindingtype,isfunction,allowedcustomprocessingsteptype',
          ...(args.filter ? { $filter: args.filter } : {}),
        })
        let params = ''
        if (args.expand === 'params' && value.length) {
          // Request parameters and response properties live in child tables and
          // are the part a caller must match exactly; they are fetched together so
          // one read answers "what does this API take and return".
          const rows = []
          for (const api of value) {
            const [requests, responses] = await Promise.all([
              page('customapirequestparameters', {
                $filter: `_customapiid_value eq ${api.customapiid}`,
                $select: 'uniquename,name,type,isoptional,description',
              }),
              page('customapiresponseproperties', {
                $filter: `_customapiid_value eq ${api.customapiid}`,
                $select: 'uniquename,name,type,description',
              }),
            ])
            rows.push({
              uniquename: api.uniquename,
              requests: requests.value,
              responses: responses.value,
            })
          }
          params = `\n请求参数 / 响应属性（${rows.length} 个 API）\n${listJson(rows, { detail: 'full' })}`
        }
        return textOut(`${value.length} 个自定义 API${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}${params}`)
      }

      if (args.resource === 'sitemaps') {
        const { value } = await page('msdyn_sitemaps', {})
        return textOut(`${value.length} 个站点地图\n${listJson(value, { detail })}`)
      }

      if (args.resource === 'dependencies') {
        // "What breaks if I touch this" is the question every managed-layer change
        // has to answer first, and it lives in one platform action rather than a
        // readable table. `RetrieveDependenciesForDelete` returns exactly the set
        // that blocks a delete, so the answer is honest: these are the dependents
        // that must be handled, not the complete reference graph.
        const target = await resolveComponentTarget(runtime, key, env, args, { signal })
        const response = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'RetrieveDependenciesForDelete',
          body: { ObjectId: target.id, ComponentType: target.type },
          capability: 'metadata.read',
          signal,
          tool: 'dv_metadata_read',
        })
        const rows = response.data?.EntityCollection?.Entities ?? response.data?.value ?? []
        const resolved = await describeDependencies(runtime, key, env, rows, { signal })
        return textOut(
          `${target.label}：${rows.length} 条依赖（平台口径：删除前必须先处理）\n${resolved}`,
        )
      }

      if (!args.entity) {
        throw new DvError(`resource=${args.resource} 需要 entity。`, { code: 'bad-args' })
      }
      const entity = assertEntityName(args.entity)

      if (args.resource === 'attributes') {
        // `name` and `attribute` both mean "this one column": ignoring
        // `attribute` here returned every column of the table, truncated, which
        // reads as a tool bug to whoever asked about one column.
        const single = args.name ?? args.attribute
        if (single) {
          const attrName = assertIdentifier(single, args.name ? 'name' : 'attribute')
          const cast = args.cast ? `/Microsoft.Dynamics.CRM.${assertIdentifier(args.cast, 'cast')}` : ''
          let response
          try {
            response = await runtime.gateway.request(key, env, {
              path: `EntityDefinitions(LogicalName='${escape(entity)}')/Attributes(LogicalName='${escape(attrName)}')${cast}`,
              query: args.cast ? undefined : { $select: 'LogicalName,SchemaName,AttributeType,IsCustomAttribute,IsCustomizable,RequiredLevel' },
              capability: 'metadata.read',
              signal,
              tool: 'dv_metadata_read',
            })
          } catch (error) {
            if (!/^Dataverse 返回 (400|404)/.test(String(error?.message ?? ''))) throw error
            const list = await attributeIndex(runtime, key, env, entity, { signal, tool: 'dv_metadata_read' })
            const close = nearestNames(list.flatMap((row) => [row.logical, row.schema]), attrName)
            throw new DvError(`表 ${entity} 没有列 ${attrName}。`, {
              code: 'attribute-not-found',
              hint: `可能是：${close.length > 0 ? close.join('、') : '（没有相近的列名）'}。列名区分大小写，通常是全小写。`,
            })
          }
          applyDisplayNames(response.data, pick)
          exposeCustomization([response.data])
          return textOut(json(response.data))
        }
        const { value, truncated } = await page(`EntityDefinitions(LogicalName='${escape(entity)}')/Attributes`, {
          $select: args.select ?? 'LogicalName,SchemaName,AttributeType,IsCustomAttribute,IsCustomizable,RequiredLevel',
          ...(args.filter ? { $filter: args.filter } : {}),
          $orderby: 'LogicalName',
        })
        applyDisplayNames(value, pick)
        exposeCustomization(value)
        return textOut(`${value.length} 个列${truncated ? '（已截断）' : ''}${languageNote(displayLanguage)}\n${listJson(value, { detail })}`)
      }

      if (args.resource === 'forms') {
        const { value, truncated } = await page('systemforms', {
          $select: args.select ?? 'name,type,objecttypecode,formactivationstate',
          $filter: `objecttypecode eq '${escape(entity)}'`,
        })
        return textOut(`${value.length} 个窗体${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`)
      }

      if (args.resource === 'views') {
        const { value, truncated } = await page('savedqueries', {
          $select: args.select ?? 'name,querytype,returnedtypecode,isdefault',
          $filter: `returnedtypecode eq '${escape(entity)}'`,
        })
        return textOut(`${value.length} 个视图${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`)
      }

      if (args.resource === 'option_sets') {
        if (args.name) {
          // GlobalOptionSetDefinitions does not support `$filter`; address the set by name.
          const response = await runtime.gateway.request(key, env, {
            path: `GlobalOptionSetDefinitions(Name='${escape(args.name)}')`,
            capability: 'metadata.read',
            signal,
            tool: 'dv_metadata_read',
          })
          applyDisplayNames(response.data, pick)
          return textOut(`${json(response.data)}\n${languageNote(displayLanguage)}`)
        }
        if (!args.attribute) {
          throw new DvError('option_sets 需要 name（全局选项集）或 entity+attribute（本地选项集）。', { code: 'bad-args' })
        }
        const language = displayLanguage ?? 1033
        // Two sources, because neither is reliable alone: the typed metadata is
        // the authority on defaults, but some deployments answer a picklist
        // attribute without `OptionSet` at all. `stringmaps` holds the value →
        // label pairs for exactly these columns, so it is the honest fallback
        // instead of an empty payload.
        let row
        let metadataError
        try {
          const response = await runtime.gateway.request(key, env, {
            // The cast has to sit on the *collection*: casting the key path
            // (`Attributes(LogicalName='x')/Microsoft.Dynamics.CRM.PicklistAttributeMetadata`)
            // answers with the base attribute shape, which has no `OptionSet` — the
            // options were missing from every response while the call "succeeded".
            path: `EntityDefinitions(LogicalName='${escape(entity)}')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata`,
            query: {
              $filter: `LogicalName eq '${escape(args.attribute)}'`,
              $select: 'LogicalName,OptionSet',
              $top: '1',
            },
            capability: 'metadata.read',
            signal,
            tool: 'dv_metadata_read',
          })
          row = response.data?.value?.[0]
        } catch (error) {
          metadataError = error
        }
        if (row?.OptionSet?.Options?.length) {
          applyDisplayNames(row, pick)
          return textOut(`${json(row)}\n${languageNote(displayLanguage)}`)
        }
        if (!row && metadataError) {
          throw new DvError(`读不到列 ${entity}.${args.attribute} 的选项元数据：${firstLine(metadataError.message)}`, {
            code: 'metadata-unavailable',
            hint: '确认列的逻辑名；元数据读不出时也可以用 dv_query entity=stringmaps 核对选项值。',
          })
        }
        if (!row) {
          throw new DvError(`没找到列：${entity}.${args.attribute}`, {
            code: 'attribute-not-found',
            hint: '用 dv_metadata_read resource=attributes 先确认列的逻辑名。',
          })
        }
        const maps = await page('stringmaps', {
          $select: 'attributevalue,value,langid',
          $filter: `objecttypecode eq '${escape(entity)}' and attributename eq '${escape(args.attribute)}'`
            + (language ? ` and langid eq ${Number(language)}` : ''),
        })
        if (!maps.value.length) {
          throw new DvError(`列 ${entity}.${args.attribute} 没有选项集。`, {
            code: 'not-a-picklist',
            hint: '只有选项列（Picklist/Choice）有选项值；元数据没有 OptionSet 且 stringmaps 为空时，通常是列名或类型不对。',
          })
        }
        const options = maps.value
          .map((item) => ({ value: item.attributevalue, label: item.value }))
          .sort((a, b) => Number(a.value) - Number(b.value))
        return textOut(`${json({
          LogicalName: args.attribute,
          EntityLogicalName: entity,
          Source: 'stringmaps',
          OptionSet: { Options: options },
        })}\n（元数据未带 OptionSet，选项值取自 stringmaps，语言 ${language}）`)
      }

      if (args.resource === 'relationships') {
        const [oneToMany, manyToMany] = await Promise.all([
          page(`EntityDefinitions(LogicalName='${escape(entity)}')/OneToManyRelationships`, {}),
          page(`EntityDefinitions(LogicalName='${escape(entity)}')/ManyToManyRelationships`, {}),
        ])
        return textOut(`一对多 ${oneToMany.value.length} 条，多对多 ${manyToMany.value.length} 条\n${json({
          oneToMany: oneToMany.value.map((row) => ({ schema: row.SchemaName, target: row.ReferencingEntity, cascade: row.CascadeConfiguration })),
          manyToMany: manyToMany.value.map((row) => ({ schema: row.SchemaName })),
        })}`)
      }

      if (args.resource === 'keys') {
        const { value } = await page(`EntityDefinitions(LogicalName='${escape(entity)}')/Keys`, {})
        return textOut(json(value.map((row) => ({ schema: row.SchemaName, keyAttributes: row.KeyAttributes }))))
      }

      throw new DvError(`未知 resource：${args.resource}`, { code: 'bad-resource', hint: `可用：${RESOURCES.join(', ')}。` })
    },
  }, runtime))
}
