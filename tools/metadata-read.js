/**
 * `dv_metadata_read` — the structure queries.
 *
 * One tool, a fixed resource catalogue: tables, columns, forms, views, option
 * sets, relationships, keys, custom APIs, sitemaps. Reads use `metadata.read`
 * (granted by default); the catalogue is fixed so a query cannot be turned
 * into arbitrary URL construction.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertIdentifier, json, listJson } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const RESOURCES = ['entities', 'attributes', 'forms', 'views', 'option_sets', 'relationships', 'keys', 'custom_apis', 'sitemaps']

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

export function register(ctx, runtime) {
  return ctx.tools.register({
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
        attribute: { type: 'string', description: 'For option_sets: the picklist/choice column.' },
        cast: { type: 'string', description: 'For attributes: derived metadata, e.g. PicklistAttributeMetadata.' },
        filter: { type: 'string', description: 'OData $filter, e.g. "IsCustomEntity eq true".' },
        select: { type: 'string', description: 'Comma-separated properties; defaults per resource.' },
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
      // looking at the wrong problem. Refuse locally with the actual rule.
      if (args.filter && /\b(contains|startswith|endswith)\s*\(/i.test(args.filter)) {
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
        const filter = args.name
          ? `LogicalName eq '${escape(args.name)}'`
          : args.filter
        // `EntityDefinitions` supports `$select` / `$filter` only: metadata rows are not
        // paged server-side, so `$top` and `$orderby` are rejected ("query parameter not supported").
        const response = await runtime.gateway.request(key, env, {
          path: 'EntityDefinitions',
          query: {
            $select: args.select ?? 'LogicalName,SchemaName,EntitySetName,IsCustomEntity,IsManaged',
            ...(filter ? { $filter: filter } : {}),
          },
          capability: 'metadata.read',
          signal,
          tool: 'dv_metadata_read',
        })
        const value = response.data?.value ?? []
        applyDisplayNames(value, pick)
        return textOut(`${value.length} 张表${languageNote(displayLanguage)}\n${listJson(value, { detail })}`)
      }

      if (!args.entity) {
        throw new DvError(`resource=${args.resource} 需要 entity。`, { code: 'bad-args' })
      }
      const entity = assertEntityName(args.entity)

      if (args.resource === 'attributes') {
        if (args.name) {
          const attrName = assertIdentifier(args.name, 'name')
          const cast = args.cast ? `/Microsoft.Dynamics.CRM.${assertIdentifier(args.cast, 'cast')}` : ''
          const response = await runtime.gateway.request(key, env, {
            path: `EntityDefinitions(LogicalName='${escape(entity)}')/Attributes(LogicalName='${escape(attrName)}')${cast}`,
            query: args.cast ? undefined : { $select: 'LogicalName,SchemaName,AttributeType,IsCustomAttribute,RequiredLevel' },
            capability: 'metadata.read',
            signal,
            tool: 'dv_metadata_read',
          })
          applyDisplayNames(response.data, pick)
          return textOut(json(response.data))
        }
        const { value, truncated } = await page(`EntityDefinitions(LogicalName='${escape(entity)}')/Attributes`, {
          $select: args.select ?? 'LogicalName,SchemaName,AttributeType,IsCustomAttribute,RequiredLevel',
          ...(args.filter ? { $filter: args.filter } : {}),
          $orderby: 'LogicalName',
        })
        applyDisplayNames(value, pick)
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
        const response = await runtime.gateway.request(key, env, {
          path: `EntityDefinitions(LogicalName='${escape(entity)}')/Attributes(LogicalName='${escape(args.attribute)}')/Microsoft.Dynamics.CRM.PicklistAttributeMetadata`,
          query: { $select: 'LogicalName,OptionSet' },
          capability: 'metadata.read',
          signal,
          tool: 'dv_metadata_read',
        })
        applyDisplayNames(response.data, pick)
        return textOut(`${json(response.data)}\n${languageNote(displayLanguage)}`)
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

      if (args.resource === 'custom_apis') {
        const { value, truncated } = await page('customapis', {
          $select: 'uniquename,name,displayname,bindingtype,isfunction,allowedsteptype',
          ...(args.filter ? { $filter: args.filter } : {}),
        })
        return textOut(`${value.length} 个自定义 API${truncated ? '（已截断）' : ''}\n${listJson(value, { detail })}`)
      }

      if (args.resource === 'sitemaps') {
        const { value } = await page('msdyn_sitemaps', {})
        return textOut(`${value.length} 个站点地图\n${listJson(value, { detail })}`)
      }

      throw new DvError(`未知 resource：${args.resource}`, { code: 'bad-resource', hint: `可用：${RESOURCES.join(', ')}。` })
    },
  })
}
