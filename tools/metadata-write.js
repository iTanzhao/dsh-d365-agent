/**
 * `dv_metadata_write` — structure changes, always as a plan first.
 *
 * Nothing here executes on the planning call: the plan lands in the store, the
 * operator confirms it in `execute`, and the hash guards against a plan edited
 * or produced for another environment. Published customizations are global
 * surface changes, so the confirmation card shows exactly what will change.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertIdentifier, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { cancelPlan, claimPlan, createPlan, finishPlan, listPlans, loadPlan } from '../lib/plans.js'
import { clearMetaCache } from '../lib/meta-cache.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['plan-add-attribute', 'plan-update-attribute', 'plan-add-options', 'plan-update-entity', 'plan-view-columns', 'plan-create-entity', 'plan-create-relationship', 'plan-create-key', 'plan-delete-key', 'plan-create-custom-api', 'plan-delete-attribute', 'plan-delete-entity', 'list', 'show', 'execute', 'cancel', 'apply']

/** Custom API request/response member types, as the platform numbers them. */
const CUSTOM_API_MEMBER_TYPES = {
  boolean: 0, datetime: 1, decimal: 2, entity: 3, entitycollection: 4, entityreference: 5,
  float: 6, integer: 7, money: 8, picklist: 9, string: 10, stringarray: 11, guid: 12,
}

const BINDING_TYPES = { global: 0, entity: 1, entitycollection: 2 }
/**
 * Add/remove <attribute> rows for the view's own entity inside a fetchxml.
 * Returns undefined when the xml has no entity block for that table.
 */
function updateFetchXmlAttributes(xml, entity, add, removed) {
  if (!xml) return undefined
  const match = xml.match(new RegExp(`<entity[^>]*name=["']${entity}["'][^>]*>`, 'i'))
  if (!match) return undefined
  const bodyStart = match.index + match[0].length
  const end = xml.indexOf('</entity>', bodyStart)
  if (end < 0) return undefined
  let body = xml.slice(bodyStart, end)
  for (const column of removed) {
    body = body.replace(new RegExp(`\\s*<attribute\\s+name=["']${column}["'][^>]*/>`, 'gi'), '')
  }
  for (const column of add) {
    if (new RegExp(`<attribute\\s+name=["']${column}["']`, 'i').test(body)) continue
    body += `<attribute name="${column}" />`
  }
  return xml.slice(0, bodyStart) + body + xml.slice(end)
}

const TYPE_MAP = {
  string: { odata: 'StringAttributeMetadata', extra: (args) => ({ MaxLength: clamp(args.maxLength ?? 100, 1, 4000) }) },
  memo: { odata: 'MemoAttributeMetadata', extra: (args) => ({ MaxLength: clamp(args.maxLength ?? 2000, 1, 1048576) }) },
  integer: { odata: 'IntegerAttributeMetadata', extra: () => ({ Format: 'None' }) },
  decimal: { odata: 'DecimalAttributeMetadata', extra: (args) => ({ Precision: clamp(args.precision ?? 2, 0, 10) }) },
  money: { odata: 'MoneyAttributeMetadata', extra: (args) => ({ Precision: clamp(args.precision ?? 2, 0, 4) }) },
  boolean: { odata: 'BooleanAttributeMetadata', extra: (args) => ({
    OptionSet: {
      TrueOption: { Value: 1, Label: label('是', args.language) },
      FalseOption: { Value: 0, Label: label('否', args.language) },
    },
  }) },
  datetime: { odata: 'DateTimeAttributeMetadata', extra: () => ({ Format: 'DateAndTime' }) },
}

function clamp(value, min, max) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(Math.max(number, min), max) : min
}

function label(text, language = 1033) {
  return { LocalizedLabels: [{ Label: text, LanguageCode: language }], UserLocalizedLabel: { Label: text, LanguageCode: language } }
}

function escape(value) {
  return String(value).replace(/'/g, "''")
}

function parseLabels(labels) {
  const result = []
  for (const raw of labels ?? []) {
    const text = String(raw).trim()
    if (!text) continue
    const match = /^(-?\d+)\s*\|\s*(.+)$/.exec(text)
    if (!match) {
      throw new DvError(`选项格式应为 "123|显示名"：${text}`, { code: 'bad-args', hint: '值是 1..1000000000 之间的整数。' })
    }
    const value = Number(match[1])
    if (!Number.isInteger(value) || value < 1 || value > 1000000000 || result.some((item) => item.Value === value)) {
      throw new DvError(`选项值不合法或重复：${value}`, { code: 'bad-args', hint: '每个值是 1..1000000000 的唯一整数。' })
    }
    result.push({ Value: value, Label: label(match[2].trim()) })
  }
  return result
}

function viewCellNames(layoutXml) {
  const names = []
  for (const match of layoutXml.matchAll(/<cell\s+name="([^"]+)"/g)) names.push(match[1])
  return names
}

function editViewColumns(layoutXml, entity, add, remove) {
  let xml = layoutXml
  if (!/<row[\s>]/.test(xml)) {
    throw new DvError('视图 layoutxml 没有 row 元素，无法编辑。', { code: 'bad-view' })
  }
  const present = new Set(viewCellNames(xml))
  const added = []
  const removed = []
  let inserted = ''
  for (const field of add) {
    if (present.has(field)) continue
    inserted += `<cell name="${field}" width="150" />`
    added.push(field)
  }
  if (inserted) xml = xml.replace(/<\/row>/, `${inserted}</row>`)
  for (const field of remove) {
    if (!present.has(field)) continue
    xml = xml.replace(new RegExp(`<cell\\s+name="${field}"[^>]*/>`, 'g'), '')
    removed.push(field)
  }
  return { xml, added, removed }
}

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value))

// Publisher-prefixed schema name: prefix_name, both segments letters/digits only
// (underscores inside a segment are rejected by the platform).
const SCHEMA_RE = /^[A-Za-z][A-Za-z0-9]*_[A-Za-z][A-Za-z0-9]*$/
const ENTITY_SET_RE = /^[A-Za-z][A-Za-z0-9_]*$/

function assertSchemaName(value, what) {
  const name = String(value ?? '').trim()
  if (!SCHEMA_RE.test(name)) {
    throw new DvError(`${what}不合法：${name || '（空）'}`, { code: 'bad-args', hint: '形如 contoso_Region（带发布者前缀，仅字母数字）。' })
  }
  return name
}

// Relationship schema names in the wild carry several segments
// (new_Risk_Account); the platform accepts those, so the rule is looser.
function assertRelationshipSchemaName(value) {
  const name = String(value ?? '').trim()
  if (!/^[A-Za-z][A-Za-z0-9]*(_[A-Za-z0-9]+)+$/.test(name)) {
    throw new DvError(`关系 SchemaName 不合法：${name || '（空）'}`, { code: 'bad-args', hint: '形如 contoso_Risk_Account。' })
  }
  return name
}

function describeOps(plan) {
  const lines = plan.payload.ops.map((op, index) => {
    switch (op.op) {
      case 'add-attribute':
        return `${index + 1}. 新增列 ${op.entity}.${op.attribute}（${op.type}${op.maxLength ? `，max ${op.maxLength}` : ''}）`
      case 'update-attribute':
        return `${index + 1}. 修改列 ${op.entity}.${op.attribute}（${Object.keys(op.values).join(', ')}）`
      case 'add-options':
        return `${index + 1}. 选项集 ${op.entity}.${op.attribute} 追加 ${op.options.map((item) => item.Label).join(', ')}`
      case 'update-entity':
        return `${index + 1}. 修改表 ${op.entity}（${Object.keys(op.values).join(', ')}）`
      case 'view-columns':
        return `${index + 1}. 视图「${op.view}」+${(op.add ?? []).join(', ') || '无'} -${(op.remove ?? []).join(', ') || '无'}`
      case 'create-entity':
        return `${index + 1}. 新建表 ${op.entity}（SchemaName ${op.schemaName}，主名 ${op.primaryNameAttribute}，${op.ownershipType}）`
      case 'create-relationship':
        return op.relationshipType === 'n:n'
          ? `${index + 1}. 新建 N:N 关系 ${op.schemaName}（${op.entity} ↔ ${op.relatedEntity}，交集表 ${op.intersectEntityName}）`
          : `${index + 1}. 新建 1:N 关系 ${op.schemaName}（${op.entity}.${op.lookupSchemaName} → ${op.relatedEntity}）`
      case 'create-key':
        return `${index + 1}. 新建备用键 ${op.entity}.${op.schemaName}（${op.columns.join(', ')}）`
      case 'delete-key':
        return `${index + 1}. 删除备用键 ${op.entity}.${op.name}（外部系统按该键引用会断开）`
      case 'create-custom-api':
        return `${index + 1}. 新建自定义 API ${op.schemaName}（${op.bindingType}${op.boundEntity ? ` / ${op.boundEntity}` : ''}，`
          + `${op.isFunction ? '函数' : '操作'}，请求参数 ${op.requestParameters.length} 个，响应属性 ${op.responseProperties.length} 个）`
      case 'delete-attribute':
        return `${index + 1}. 删除列 ${op.entity}.${op.attribute}（数据不可恢复）`
      case 'delete-entity':
        return `${index + 1}. 删除表 ${op.entity}（含其数据与关系，不可恢复）`
      default:
        return `${index + 1}. ${op.op}`
    }
  })
  return lines.join('\n')
}

function parseCustomApiMembers(raw, kind) {
  const rows = []
  for (const item of raw ?? []) {
    const name = String(item?.name ?? '').trim()
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
      throw new DvError(`${kind}名不合法：${name || '(空)'}`, { code: 'bad-args', hint: '字母开头，仅字母数字与下划线。' })
    }
    const type = String(item?.type ?? 'string').toLowerCase()
    const value = CUSTOM_API_MEMBER_TYPES[type]
    if (value === undefined) {
      throw new DvError(`不支持的${kind}类型：${type}`, { code: 'bad-args', hint: `可用：${Object.keys(CUSTOM_API_MEMBER_TYPES).join(', ')}。` })
    }
    rows.push({
      uniquename: name,
      type: value,
      isOptional: item?.optional === true || item?.isOptional === true,
      ...(item?.description ? { description: String(item.description) } : {}),
    })
  }
  return rows
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_metadata_write',
    description:
      'Change Dataverse structure: create tables, relationships, alternate keys and custom APIs, add/update/delete columns, add option values, '
      + 'rename tables, edit view columns, delete tables. '
      + 'Every change is prepared as a plan and applied only after confirmation in execute (plans expire in 10 minutes); deletions publish wholesale. '
      + 'Needs `metadata.write` (and `solution.write` when you pass publish; table and relationship creation always publish). '
      + 'Read the structure with dv_metadata_read first.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'Prepare, inspect or execute a change plan.' },
        entity: { type: 'string', description: 'Table logical name.' },
        attribute: { type: 'string', description: 'Column logical name (for update/add-options).' },
        name: { type: 'string', description: 'For plan-delete-key: the key SchemaName (same as key).' },
        schemaName: { type: 'string', description: 'New column / table / relationship SchemaName with the maker prefix, e.g. contoso_Region.' },
        displayCollectionName: { type: 'string', description: 'Plural display name for a new table.' },
        entitySetName: { type: 'string', description: 'Entity set (plural API name) for a new table; defaults to schemaName lowercased + s.' },
        primaryNameAttribute: { type: 'string', description: 'Primary name column logical name for a new table; defaults to <prefix>_name.' },
        ownershipType: { type: 'string', description: 'UserOwned (default) or OrganizationOwned.' },
        relationshipType: { type: 'string', description: 'For plan-create-relationship: 1:n (default) or n:n.' },
        relatedEntity: { type: 'string', description: 'For plan-create-relationship: the other table logical name.' },
        lookupSchemaName: { type: 'string', description: 'For 1:n: lookup column SchemaName on the referencing table.' },
        lookupDisplayName: { type: 'string', description: 'For 1:n: lookup display name (defaults to relatedEntity).' },
        intersectEntityName: { type: 'string', description: 'For n:n: intersect table name (defaults to schemaName lowercased).' },
        columns: { type: 'array', items: { type: 'string' }, description: 'For plan-create-key: column logical names that form the alternate key.' },
        bindingType: { type: 'string', description: 'For plan-create-custom-api: global (default), entity, entitycollection.' },
        boundEntity: { type: 'string', description: 'For plan-create-custom-api with entity binding: the table logical name.' },
        isFunction: { type: 'boolean', description: 'For plan-create-custom-api: true creates a function (GET), false an action (POST).' },
        pluginType: { type: 'string', description: 'For plan-create-custom-api: plug-in class name (typename) to bind; omit to create the shell only.' },
        requestParameters: {
          type: 'array',
          description: 'For plan-create-custom-api: [{ name, type: string|integer|decimal|boolean|datetime|guid|entity|entitycollection|entityreference|float|money|picklist|stringarray, optional, description }]',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              name: { type: 'string' },
              type: { type: 'string' },
              optional: { type: 'boolean' },
              description: { type: 'string' },
            },
          },
        },
        responseProperties: {
          type: 'array',
          description: 'For plan-create-custom-api: [{ name, type, description }] — same type vocabulary as requestParameters.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              name: { type: 'string' },
              type: { type: 'string' },
              description: { type: 'string' },
            },
          },
        },
        key: { type: 'string', description: 'For plan-delete-key: the key SchemaName (alias of name).' },
        attributeType: { type: 'string', description: 'string (default), memo, integer, decimal, money, boolean, datetime.' },
        displayName: { type: 'string', description: 'Display name.' },
        description: { type: 'string', description: 'Description text.' },
        maxLength: { type: 'integer', description: 'Max length for string/memo.' },
        precision: { type: 'integer', description: 'Decimal places for decimal/money.' },
        requiredLevel: { type: 'string', description: 'None (default), Recommended, Required.' },
        labels: { type: 'array', description: 'Options to add, each "123|显示名".', items: { type: 'string' } },
        view: { type: 'string', description: 'System view name (for plan-view-columns).' },
        add: { type: 'array', description: 'Columns to add to the view.', items: { type: 'string' } },
        remove: { type: 'array', description: 'Columns to remove from the view.', items: { type: 'string' } },
        language: { type: 'integer', description: 'Label language code (default 1033).' },
        publish: { type: 'boolean', description: 'Publish after apply (default true; pass false to batch later).' },
        planId: { type: 'string', description: 'Plan id for show/execute/cancel.' },
        top: { type: 'integer', description: 'Plan list cap (default 10).' },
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

      const makePlan = async (ops, summary) => {
        const plan = await createPlan(runtime, { kind: 'metadata', envKey: key, envUrl: env.url, payload: { ops } })
        return textOut(`已准备变更计划（未执行任何修改）\n计划 ID：${plan.id}\n环境：${key}（${env.url}）\n\n${summary}\n\n下一步：确认无误后调用 dv_metadata_write action=execute planId=${plan.id} 并批准执行；计划 10 分钟后过期。`)
      }

      if (args.action === 'plan-add-attribute') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const schemaName = String(args.schemaName ?? '').trim()
        if (!/^[A-Za-z][A-Za-z0-9]*_[A-Za-z][A-Za-z0-9]*$/.test(schemaName)) {
          throw new DvError(`SchemaName 不合法：${schemaName}`, { code: 'bad-args', hint: '形如 contoso_Region（带发布者前缀，仅字母数字）。' })
        }
        const type = String(args.attributeType ?? 'string').toLowerCase()
        const typeSpec = TYPE_MAP[type]
        if (!typeSpec) throw new DvError(`不支持的列类型：${type}`, { code: 'bad-args', hint: `可用：${Object.keys(TYPE_MAP).join(', ')}。` })
        const op = {
          op: 'add-attribute',
          entity,
          attribute: schemaName,
          type,
          displayName: args.displayName ?? schemaName,
          maxLength: args.maxLength,
          precision: args.precision,
          requiredLevel: args.requiredLevel ?? 'None',
        }
        return makePlan([op], `将新增列：${entity}.${schemaName}\n类型：${type}，显示名：${op.displayName}\n提示：新增列会出现在表单/视图前需手动加入；发布后可立即使用。`)
      }

      if (args.action === 'plan-update-attribute') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const attribute = assertIdentifier(args.attribute, '列逻辑名').toLowerCase()
        const values = {}
        if (args.displayName) values.displayName = args.displayName
        if (args.description !== undefined) values.description = args.description
        if (args.maxLength !== undefined) values.maxLength = clamp(args.maxLength, 1, 1048576)
        if (args.precision !== undefined) values.precision = clamp(args.precision, 0, 10)
        if (args.requiredLevel) values.requiredLevel = args.requiredLevel
        if (Object.keys(values).length === 0) throw new DvError('至少要提供 displayName/description/maxLength/precision/requiredLevel 之一。', { code: 'bad-args' })
        return makePlan([{ op: 'update-attribute', entity, attribute, values }], `将修改列：${entity}.${attribute}\n${Object.entries(values).map(([field, value]) => `  ${field} → ${value}`).join('\n')}`)
      }

      if (args.action === 'plan-add-options') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const attribute = assertIdentifier(args.attribute, '列逻辑名').toLowerCase()
        const options = parseLabels(args.labels)
        if (options.length === 0) throw new DvError('需要 labels（"123|显示名"）。', { code: 'bad-args' })
        return makePlan([{ op: 'add-options', entity, attribute, options }], `将向选项集 ${entity}.${attribute} 追加 ${options.length} 个值：\n${options.map((item) => `  ${item.Value} = ${item.Label.LocalizedLabels[0].Label}`).join('\n')}\n提示：值一旦写入普通用户无法修改；由全局选项集继承的列需先解除绑定。`)
      }

      if (args.action === 'plan-update-entity') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const values = {}
        if (args.displayName) values.displayName = args.displayName
        if (args.description !== undefined) values.description = args.description
        if (Object.keys(values).length === 0) throw new DvError('至少要提供 displayName 或 description。', { code: 'bad-args' })
        return makePlan([{ op: 'update-entity', entity, values }], `将修改表：${entity}\n${Object.entries(values).map(([field, value]) => `  ${field} → ${value}`).join('\n')}`)
      }

      if (args.action === 'plan-view-columns') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const view = String(args.view ?? '').trim()
        if (!view) throw new DvError('需要 view（系统视图名称）。', { code: 'bad-args' })
        const add = (args.add ?? []).map(String)
        const remove = (args.remove ?? []).map(String)
        if (add.length === 0 && remove.length === 0) throw new DvError('至少提供 add 或 remove 之一。', { code: 'bad-args' })
        for (const field of [...add, ...remove]) {
          if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field)) throw new DvError(`列名不合法：${field}`, { code: 'bad-args' })
        }
        return makePlan([{ op: 'view-columns', entity, view, add, remove }], `将编辑视图「${view}」（${entity}）\n新增：${add.join(', ') || '无'}\n移除：${remove.join(', ') || '无'}`)
      }

      if (args.action === 'plan-create-entity') {
        assertCapability(config.policy, key, 'metadata.write')
        const schemaName = assertSchemaName(args.schemaName, '新表 SchemaName ')
        const displayName = String(args.displayName ?? '').trim()
        if (!displayName) throw new DvError('需要 displayName（表的显示名）。', { code: 'bad-args' })
        const prefix = schemaName.split('_')[0]
        const primaryNameAttribute = String(args.primaryNameAttribute ?? `${prefix}_name`).trim().toLowerCase()
        if (!/^[a-z][a-z0-9_]*$/.test(primaryNameAttribute)) {
          throw new DvError(`主名列不合法：${primaryNameAttribute}`, { code: 'bad-args', hint: '逻辑名全小写，如 contoso_name。' })
        }
        const entitySetName = String(args.entitySetName ?? `${schemaName.toLowerCase()}s`).trim()
        if (!ENTITY_SET_RE.test(entitySetName)) throw new DvError(`实体集名不合法：${entitySetName}`, { code: 'bad-args' })
        const ownershipType = String(args.ownershipType ?? 'UserOwned')
        if (!['UserOwned', 'OrganizationOwned'].includes(ownershipType)) {
          throw new DvError(`ownershipType 只能是 UserOwned 或 OrganizationOwned：${ownershipType}`, { code: 'bad-args' })
        }
        const op = {
          op: 'create-entity',
          entity: schemaName.toLowerCase(),
          schemaName,
          displayName,
          displayCollectionName: String(args.displayCollectionName ?? displayName),
          description: String(args.description ?? ''),
          primaryNameAttribute,
          entitySetName,
          ownershipType,
        }
        return makePlan([op], `将新建表：${op.entity}（「${displayName}」）\n主名列：${primaryNameAttribute}\n实体集：${entitySetName}\n归属：${ownershipType}\n提示：新表没有任何列（除主名）与表单；加列用 plan-add-attribute，加关系用 plan-create-relationship。`)
      }

      if (args.action === 'plan-create-relationship') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const relatedEntity = assertEntityName(args.relatedEntity ?? '')
        const relationshipType = String(args.relationshipType ?? '1:n').toLowerCase().replace(/_/g, '-')
        const schemaName = assertRelationshipSchemaName(args.schemaName)
        if (relationshipType === 'n:n' || relationshipType === 'many-to-many') {
          const op = {
            op: 'create-relationship',
            relationshipType: 'n:n',
            entity,
            relatedEntity,
            schemaName,
            intersectEntityName: String(args.intersectEntityName ?? schemaName.toLowerCase()),
          }
          return makePlan([op], `将新建 N:N 关系：${schemaName}\n${entity} ↔ ${relatedEntity}\n交集表：${op.intersectEntityName}\n提示：N:N 会在两个表上都生成导航列，界面需手动加入子网格。`)
        }
        if (relationshipType !== '1:n' && relationshipType !== 'one-to-many') {
          throw new DvError(`不支持的 relationshipType：${args.relationshipType}`, { code: 'bad-args', hint: '1:n 或 n:n。' })
        }
        const lookupSchemaName = assertSchemaName(args.lookupSchemaName ?? `${entity.split('_')[0]}_${relatedEntity.replace(/_/g, '')}id`, '查找列 SchemaName ')
        const op = {
          op: 'create-relationship',
          relationshipType: '1:n',
          entity,
          relatedEntity,
          schemaName,
          lookupSchemaName,
          lookupDisplayName: String(args.lookupDisplayName ?? relatedEntity),
        }
        return makePlan([op], `将新建 1:N 关系：${schemaName}\n${entity}.${lookupSchemaName} → ${relatedEntity}\n提示：关系创建会自动发布两侧实体；发布后查找列才能出现在表单/视图里。`)
      }

      if (args.action === 'plan-create-key' || args.action === 'plan-delete-key') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const name = String(args.name ?? args.schemaName ?? args.key ?? '').trim()
        if (!name) throw new DvError('需要 name（备用键的 SchemaName，如 contoso_Code）。', { code: 'bad-args' })
        const schemaName = assertSchemaName(name, '备用键 SchemaName ')
        const columns = [...new Set((args.columns ?? []).map((item) => String(item).trim()).filter(Boolean))]
        if (args.action === 'plan-create-key') {
          if (!columns.length) throw new DvError('需要 columns（参与键的列逻辑名，至少 1 个）。', { code: 'bad-args' })
          return makePlan([{ op: 'create-key', entity, schemaName, columns }], `将新建备用键：${entity}.${schemaName}\n列：${columns.join(', ')}\n提示：键要求列组合唯一；平台建索引是异步的，已有重复值会失败。`)
        }
        return makePlan([{ op: 'delete-key', entity, name: schemaName }], `将删除备用键：${entity}.${schemaName}\n提示：外部系统按该键引用记录会断开；索引随删除清理。`)
      }

      if (args.action === 'plan-create-custom-api') {
        assertCapability(config.policy, key, 'metadata.write')
        const schemaName = assertSchemaName(String(args.schemaName ?? '').trim(), '自定义 API 唯一名 ')
        const bindingType = String(args.bindingType ?? 'global').toLowerCase()
        if (BINDING_TYPES[bindingType] === undefined) {
          throw new DvError(`不支持的绑定类型：${bindingType}`, { code: 'bad-args', hint: 'global / entity / entitycollection。' })
        }
        const boundEntity = bindingType === 'global' ? undefined : assertEntityName(args.boundEntity)
        const requestParameters = parseCustomApiMembers(args.requestParameters, '请求参数')
        const responseProperties = parseCustomApiMembers(args.responseProperties, '响应属性')
        const op = {
          op: 'create-custom-api',
          schemaName,
          displayName: args.displayName ?? schemaName,
          description: args.description,
          bindingType,
          boundEntity,
          isFunction: args.isFunction === true,
          pluginType: args.pluginType ? String(args.pluginType).trim() : undefined,
          requestParameters,
          responseProperties,
        }
        return makePlan([op], `将新建自定义 API：${schemaName}\n绑定：${bindingType}${boundEntity ? ` / ${boundEntity}` : ''}\n`
          + `形态：${op.isFunction ? '函数（GET）' : '操作（POST）'}\n`
          + `请求参数：${requestParameters.map((item) => `${item.uniquename}(${item.type})`).join(', ') || '无'}\n`
          + `响应属性：${responseProperties.map((item) => `${item.uniquename}(${item.type})`).join(', ') || '无'}\n`
          + `插件类型：${op.pluginType ?? '无（先建壳，稍后绑插件）'}`)
      }

      if (args.action === 'plan-delete-attribute') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        const attribute = assertIdentifier(args.attribute, '列逻辑名').toLowerCase()
        return makePlan([{ op: 'delete-attribute', entity, attribute }], `将删除列：${entity}.${attribute}\n风险：列上的数据随列一起删除，恢复只能重建（数据不可逆）；依赖该列的视图/表单/业务规则可能失效。\n发布后立即生效。`)
      }

      if (args.action === 'plan-delete-entity') {
        assertCapability(config.policy, key, 'metadata.write')
        const entity = assertEntityName(args.entity)
        return makePlan([{ op: 'delete-entity', entity }], `将删除表：${entity}\n风险：表内所有记录、关系、视图、表单一起删除，不可恢复；引用该表的查找列会失效。\n删除后发布，发布前请让业务方确认。`)
      }

      if (args.action === 'list') {
        const top = Math.min(Number(args.top ?? 10) || 10, 100)
        const plans = await listPlans(runtime, { kind: 'metadata' })
        const rows = plans.slice(0, top).map((plan) => ({
          id: plan.id,
          env: plan.env,
          status: plan.status,
          created: plan.at,
          ops: plan.payload?.ops?.length ?? 0,
        }))
        return textOut(`${rows.length} 个元数据计划（共 ${plans.length}）\n${table(rows, [
          { key: 'id', label: 'plan' },
          { key: 'env', label: 'env' },
          { key: 'status', label: 'status' },
          { key: 'ops', label: 'ops' },
          { key: 'created', label: 'created' },
        ])}`)
      }

      if (args.action === 'show') {
        const plan = await loadPlanChecked(runtime, args.planId)
        return textOut(`计划 ${plan.id}\n环境：${plan.env}（${plan.envUrl}）\n状态：${plan.status}\n创建：${plan.at} / 过期：${plan.expiresAt}\n\n${describeOps(plan)}`)
      }

      if (args.action === 'cancel') {
        const plan = await loadPlanChecked(runtime, args.planId)
        const closed = await cancelPlan(runtime, plan.id, 'cancelled from chat')
        return textOut(`计划 ${plan.id} 已作废（原状态：${plan.status}，当前：${closed.status}）。`)
      }

      if (args.action === 'execute' || args.action === 'apply') {
        const plan = await loadPlanChecked(runtime, args.planId)
        assertCapability(config.policy, key, 'metadata.write')
        // Creating a table or a relationship also publishes: the platform only
        // sees the new entity in its metadata cache after a publish, which the
        // relationship POST needs. Treat that publish as part of the operation.
        const createsStructure = plan.payload.ops.some((op) => op.op === 'create-entity' || op.op === 'create-relationship')        // Check the publish grant *before* the card: asking a person to approve
        // and then refusing on a missing capability is a dead end.
        if (args.publish !== false || createsStructure) assertCapability(config.policy, key, 'solution.write')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '执行元数据变更',
          question: `应用计划 ${plan.id}？`,
          detail: `环境：${key}（${env.url}）\n载荷摘要：sha256:${plan.hash.slice(0, 12)}\n\n${describeOps(plan)}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未修改任何元数据。')
        // Claim after approval: the plan may have expired, been cancelled, or
        // been taken by another run while the card was open.
        const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'metadata' })
        try {
          const applied = []
          for (const op of claimed.payload.ops) {
            await applyOp(runtime, ctx, key, env, op, signal, claimed.id)
            applied.push(op.op)
          }
          let published = false
          if (args.publish !== false) {
            // Deletions are published wholesale: the entity named in a scoped
            // PublishXml is already gone, so the scoped form fails. A custom API
            // has no entity to scope either. PublishAllXml is heavier but is the
            // only correct shape in both cases.
            const wholesale = claimed.payload.ops.some((op) => op.op === 'delete-attribute' || op.op === 'delete-entity' || op.op === 'create-custom-api')
            if (wholesale) {
              await runtime.gateway.request(key, env, {
                method: 'POST',
                path: 'PublishAllXml',
                body: {},
                capability: 'solution.write',
                signal,
                tool: 'dv_metadata_write',
                planId: claimed.id,
              })
            } else {
              const entitySet = new Set(claimed.payload.ops.map((op) => op.entity).filter(Boolean))
              const xml = `<importexportxml>${[...entitySet].map((entity) => `<entities><entity>${entity}</entity></entities>`).join('')}</importexportxml>`
              await runtime.gateway.request(key, env, {
                method: 'POST',
                path: 'PublishXml',
                body: { ParameterXml: xml },
                capability: 'solution.write',
                signal,
                tool: 'dv_metadata_write',
                planId: claimed.id,
              })
            }
            published = true
          }
          await finishPlan(runtime, claimed, 'executed', { applied, published })
          // The table/column shapes just changed: cached entity sets and primary keys are stale.
          clearMetaCache(key)
          return textOut(`已应用 ${applied.length} 项变更${published ? '并已发布' : ''}：\n${applied.map((op, index) => `  ${index + 1}. ${op}`).join('\n')}\n\n提示：自定义可能不会出现在现有表单/视图上，请按需加入。`)
        } catch (error) {
          // Ops before the failure may already be applied; the plan is closed as
          // unknown so it cannot be replayed blindly.
          await finishPlan(runtime, claimed, 'unknown', { error: error?.message ?? String(error) })
          throw error
        }
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}

async function loadPlanChecked(runtime, planId) {
  if (!planId) throw new DvError('需要 planId。', { code: 'bad-args' })
  return loadPlan(runtime, planId)
}

async function applyOp(runtime, ctx, key, env, op, signal, planId) {
  const gateway = runtime.gateway
  if (op.op === 'create-key') {
    await gateway.request(key, env, {
      method: 'POST',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Keys`,
      body: {
        '@odata.type': 'Microsoft.Dynamics.CRM.EntityKeyMetadata',
        SchemaName: op.schemaName,
        KeyAttributes: op.columns,
      },
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'delete-key') {
    const response = await gateway.request(key, env, {
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Keys`,
      query: { $select: 'MetadataId,SchemaName,KeyAttributes' },
      capability: 'metadata.read',
      signal,
      tool: 'dv_metadata_write',
    })
    const row = (response.data?.value ?? []).find((item) => String(item.SchemaName ?? '').toLowerCase() === op.name.toLowerCase())
    if (!row) {
      throw new DvError(`找不到备用键：${op.entity}.${op.name}`, {
        code: 'not-found',
        hint: '用 dv_metadata_read resource=keys entity=<表> 看现有键的 SchemaName。',
      })
    }
    await gateway.request(key, env, {
      method: 'DELETE',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Keys(${row.MetadataId})`,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'create-custom-api') {
    let pluginTypeId
    if (op.pluginType) {
      const found = await gateway.request(key, env, {
        path: 'plugintypes',
        query: { $filter: `typename eq '${escape(op.pluginType)}'`, $select: 'plugintypeid,typename' },
        capability: 'metadata.read',
        signal,
        tool: 'dv_metadata_write',
        planId,
      })
      const row = found.data?.value?.[0]
      if (!row) {
        throw new DvError(`找不到插件类型：${op.pluginType}`, {
          code: 'not-found',
          hint: '用 dv_pluginreg action=types 查 class 全名；或先不传 pluginType，稍后再绑定。',
        })
      }
      pluginTypeId = row.plugintypeid
    }
    await gateway.request(key, env, {
      method: 'POST',
      path: 'customapis',
      body: {
        uniquename: op.schemaName,
        name: op.displayName,
        displayname: op.displayName,
        ...(op.description ? { description: op.description } : {}),
        bindingtype: BINDING_TYPES[op.bindingType],
        ...(op.boundEntity ? { boundentitylogicalname: op.boundEntity } : {}),
        isfunction: op.isFunction,
        allowedcustomprocessingsteptype: pluginTypeId ? 2 : 0,
        ...(pluginTypeId ? { 'plugintypeid@odata.bind': `/plugintypes(${pluginTypeId})` } : {}),
      },
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    // The child tables need the API's id, and the create response does not carry
    // it reliably: read it back by unique name instead of trusting a header.
    const created = await gateway.request(key, env, {
      path: 'customapis',
      query: { $filter: `uniquename eq '${escape(op.schemaName)}'`, $select: 'customapiid' },
      capability: 'metadata.read',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    const apiId = created.data?.value?.[0]?.customapiid
    if (!apiId) throw new DvError(`自定义 API 已创建但读不回 id：${op.schemaName}`, { code: 'unknown-state' })
    for (const param of op.requestParameters) {
      await gateway.request(key, env, {
        method: 'POST',
        path: 'customapirequestparameters',
        body: {
          uniquename: param.uniquename,
          name: param.uniquename,
          type: param.type,
          isoptional: param.isOptional,
          ...(param.description ? { description: param.description } : {}),
          'customapiid@odata.bind': `/customapis(${apiId})`,
        },
        capability: 'metadata.write',
        signal,
        tool: 'dv_metadata_write',
        planId,
      })
    }
    for (const prop of op.responseProperties) {
      await gateway.request(key, env, {
        method: 'POST',
        path: 'customapiresponseproperties',
        body: {
          uniquename: prop.uniquename,
          name: prop.uniquename,
          type: prop.type,
          ...(prop.description ? { description: prop.description } : {}),
          'customapiid@odata.bind': `/customapis(${apiId})`,
        },
        capability: 'metadata.write',
        signal,
        tool: 'dv_metadata_write',
        planId,
      })
    }
    return
  }
  if (op.op === 'delete-attribute') {
    await gateway.request(key, env, {
      method: 'DELETE',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes(LogicalName='${escape(op.attribute)}')`,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'delete-entity') {
    await gateway.request(key, env, {
      method: 'DELETE',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')`,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'add-attribute') {
    const spec = TYPE_MAP[op.type]
    const body = {
      '@odata.type': `Microsoft.Dynamics.CRM.${spec.odata}`,
      SchemaName: op.attribute,
      DisplayName: label(op.displayName),
      // RequiredLevel is an AttributeRequiredLevelManagedProperty: the wire shape is
      // `{ Value: 'None' }`, a bare string is rejected with an OData deserialization error.
      RequiredLevel: { Value: op.requiredLevel ?? 'None' },
      ...spec.extra(op),
    }
    await gateway.request(key, env, {
      method: 'POST',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes`,
      body,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'update-attribute') {
    const current = await gateway.request(key, env, {
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes(LogicalName='${escape(op.attribute)}')`,
      capability: 'metadata.read',
      signal,
      tool: 'dv_metadata_write',
    })
    const attributeType = current.data?.AttributeType
    const spec = TYPE_MAP[String(attributeType ?? '').toLowerCase()] ?? TYPE_MAP.string
    const body = { '@odata.type': `Microsoft.Dynamics.CRM.${spec.odata}` }
    if (op.values.displayName) body.DisplayName = label(op.values.displayName)
    if (op.values.description !== undefined) body.Description = label(op.values.description)
    if (op.values.requiredLevel) body.RequiredLevel = { Value: op.values.requiredLevel }
    if (op.values.maxLength !== undefined) body.MaxLength = op.values.maxLength
    if (op.values.precision !== undefined) body.Precision = op.values.precision
    await gateway.request(key, env, {
      method: 'PATCH',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes(LogicalName='${escape(op.attribute)}')`,
      body,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'add-options') {
    const meta = await gateway.request(key, env, {
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes(LogicalName='${escape(op.attribute)}')`,
      query: { $select: 'LogicalName,AttributeType' },
      capability: 'metadata.read',
      signal,
      tool: 'dv_metadata_write',
    })
    const attrType = String(meta.data?.AttributeType ?? 'Picklist')
    const castType = attrType === 'MultiSelectPicklist' ? 'MultiSelectPicklistAttributeMetadata'
      : attrType === 'Status' ? 'StatusAttributeMetadata'
        : attrType === 'State' ? 'StateAttributeMetadata'
          : 'PicklistAttributeMetadata'
    const current = await gateway.request(key, env, {
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes(LogicalName='${escape(op.attribute)}')/Microsoft.Dynamics.CRM.${castType}`,
      query: { $select: 'LogicalName,OptionSet' },
      capability: 'metadata.read',
      signal,
      tool: 'dv_metadata_write',
    })
    const existing = current.data?.OptionSet?.Options ?? []
    if (current.data?.OptionSet?.IsGlobal) {
      throw new DvError('该列继承全局选项集，不能在此追加值。', { code: 'global-option-set', hint: '先解除全局绑定或改全局选项集（未提供写工具）。' })
    }
    const merged = [...existing.map((item) => ({ Value: item.Value, Label: item.Label })), ...op.options]
    await gateway.request(key, env, {
      method: 'PATCH',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')/Attributes(LogicalName='${escape(op.attribute)}')`,
      body: {
        '@odata.type': `Microsoft.Dynamics.CRM.${castType}`,
        OptionSet: { Options: merged },
      },
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'update-entity') {
    const body = {}
    if (op.values.displayName) body.DisplayName = label(op.values.displayName)
    if (op.values.description !== undefined) body.Description = label(op.values.description)
    await gateway.request(key, env, {
      method: 'PATCH',
      path: `EntityDefinitions(LogicalName='${escape(op.entity)}')`,
      body,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'view-columns') {
    const response = await gateway.request(key, env, {
      path: 'savedqueries',
      query: {
        $filter: `name eq '${escape(op.view)}' and returnedtypecode eq '${escape(op.entity)}'`,
        $select: 'name,layoutxml,fetchxml,savedqueryid',
      },
      capability: 'metadata.read',
      signal,
      tool: 'dv_metadata_write',
    })
    const view = response.data?.value?.[0]
    if (!view) throw new DvError(`找不到视图：${op.view}`, { code: 'not-found', hint: '用 dv_metadata_read resource=views 查看名称。' })
    const { xml, added, removed } = editViewColumns(view.layoutxml ?? '', op.entity, op.add ?? [], op.remove ?? [])
    // layoutxml controls which cells are drawn; fetchxml controls what the query
    // returns. A column added to only one of them renders empty or errors, so
    // both are written together.
    const fetchxml = updateFetchXmlAttributes(view.fetchxml ?? '', op.entity, added, removed)
    const body = fetchxml ? { layoutxml: xml, fetchxml } : { layoutxml: xml }
    await gateway.request(key, env, {
      method: 'PATCH',
      path: `savedqueries(${view.savedqueryid})`,
      body,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    if (added.length || removed.length) {
      ctx.log?.info?.(`[d365-agent] view ${op.view}: +${added.join(',')} -${removed.join(',')}`)
    }
    return
  }
  if (op.op === 'create-entity') {
    await gateway.request(key, env, {
      method: 'POST',
      path: 'EntityDefinitions',
      body: {
        '@odata.type': '#Microsoft.Dynamics.CRM.EntityMetadata',
        SchemaName: op.schemaName,
        DisplayName: label(op.displayName),
        DisplayCollectionName: label(op.displayCollectionName ?? op.displayName),
        Description: label(op.description || op.displayName),
        OwnershipType: op.ownershipType,
        IsActivity: false,
        HasActivities: false,
        HasNotes: false,
        PrimaryNameAttribute: op.primaryNameAttribute,
        EntitySetName: op.entitySetName,
        Attributes: [{
          '@odata.type': '#Microsoft.Dynamics.CRM.StringAttributeMetadata',
          SchemaName: `${op.primaryNameAttribute.split('_')[0]}_Name`,
          DisplayName: label('名称'),
          RequiredLevel: { Value: 'None' },
          MaxLength: 200,
          IsPrimaryName: true,
        }],
      },
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    // Publish immediately: POST RelationshipDefinitions against a table that is
    // not yet in the metadata cache fails with 0x80041102 (EntityId not found).
    await gateway.request(key, env, {
      method: 'POST',
      path: 'PublishXml',
      body: { ParameterXml: `<importexportxml><entities><entity>${op.entity}</entity></entities></importexportxml>` },
      capability: 'solution.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  if (op.op === 'create-relationship') {
    const body = op.relationshipType === 'n:n'
      ? {
        '@odata.type': '#Microsoft.Dynamics.CRM.ManyToManyRelationshipMetadata',
        SchemaName: op.schemaName,
        Entity1LogicalName: op.entity,
        Entity2LogicalName: op.relatedEntity,
        IntersectEntityName: op.intersectEntityName,
      }
      : {
        '@odata.type': '#Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata',
        SchemaName: op.schemaName,
        ReferencedEntity: op.relatedEntity,
        ReferencingEntity: op.entity,
        Lookup: {
          '@odata.type': '#Microsoft.Dynamics.CRM.LookupAttributeMetadata',
          SchemaName: op.lookupSchemaName,
          DisplayName: label(op.lookupDisplayName ?? op.relatedEntity),
          RequiredLevel: { Value: 'None' },
        },
      }
    await gateway.request(key, env, {
      method: 'POST',
      path: 'RelationshipDefinitions',
      body,
      capability: 'metadata.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    const xml = `<importexportxml><entities><entity>${op.entity}</entity><entity>${op.relatedEntity}</entity></entities></importexportxml>`
    await gateway.request(key, env, {
      method: 'POST',
      path: 'PublishXml',
      body: { ParameterXml: xml },
      capability: 'solution.write',
      signal,
      tool: 'dv_metadata_write',
      planId,
    })
    return
  }
  throw new DvError(`未知操作：${op.op}`, { code: 'bad-plan' })
}
