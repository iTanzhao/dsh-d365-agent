/**
 * `dv_diff` — compare metadata between two environments.
 *
 * The whole point of this primitive is that the raw metadata rows never reach
 * the model: both environments are read inside one execution, normalized by
 * `lib/compare.js`, and only the differences are returned. Comparing 50 tables
 * by hand would cost hundreds of thousands of tokens and still miss rows.
 *
 * Read-only by construction: it only ever asks for `metadata.read` on each side
 * and never writes.
 */
import { DvError } from '../lib/errors.js'
import { textOut } from '../lib/tool-runtime.js'
import {
  ATTRIBUTE_FIELDS,
  byLogicalName,
  capList,
  diffKeyed,
  diffOptions,
  optionValues,
  pick,
  sortDiff,
  viewColumns,
} from '../lib/compare.js'

const ACTIONS = ['compare']

const ENTITY_FIELDS = ['SchemaName', 'EntitySetName', 'PrimaryIdAttribute', 'IsCustomEntity', 'ObjectTypeCode']
const ATTRIBUTE_SELECT = 'LogicalName,SchemaName,AttributeType,IsCustomAttribute,RequiredLevel,IsPrimaryId,IsValidForCreate,IsValidForUpdate,IsValidForRead,AttributeOf'
const PICKLIST_TYPES = new Set(['Picklist', 'State', 'Status', 'MultiSelectPicklist'])

/** Read every entity's stable columns from one environment. */
async function readEntities(runtime, key, env, signal) {
  const response = await runtime.gateway.request(key, env, {
    method: 'GET',
    path: 'EntityDefinitions',
    query: { $select: `LogicalName,${ENTITY_FIELDS.join(',')}` },
    capability: 'metadata.read',
    signal,
    tool: 'dv_diff',
  })
  return byLogicalName(response?.data?.value ?? [])
}

/**
 * Read one table's base attribute rows.
 *
 * MaxLength / Precision / Format / OptionSet are NOT on the base
 * AttributeMetadata row (asking for them there is 0x80060888
 * "Could not find a property named …"): they live on the typed casts and are
 * merged in by `mergeCasts` for the types actually present in either environment.
 */
async function readBaseAttributes(runtime, key, env, entity, signal) {
  const response = await runtime.gateway.request(key, env, {
    method: 'GET',
    path: `EntityDefinitions(LogicalName='${entity.replace(/'/g, "''")}')/Attributes`,
    query: { $select: ATTRIBUTE_SELECT },
    capability: 'metadata.read',
    signal,
    tool: 'dv_diff',
  })
  return byLogicalName(response?.data?.value ?? [])
}

/** Which typed casts carry the extra comparable fields for these attribute types. */
function castNeeds(types, withOptions) {
  const needs = new Map() // cast name → selected extra fields
  for (const type of types) {
    if (type === 'String') needs.set('StringAttributeMetadata', 'LogicalName,MaxLength,Format')
    else if (type === 'Money') needs.set('MoneyAttributeMetadata', 'LogicalName,Precision')
    else if (type === 'Decimal') needs.set('DecimalAttributeMetadata', 'LogicalName,Precision')
    else if (type === 'Double') needs.set('DoubleAttributeMetadata', 'LogicalName,Precision')
    else if (type === 'DateTime') needs.set('DateTimeAttributeMetadata', 'LogicalName,Format')
  }
  if (withOptions) {
    for (const type of ['Picklist', 'State', 'Status', 'MultiSelectPicklist']) {
      if (types.has(type)) needs.set(`${type}AttributeMetadata`, 'LogicalName,OptionSet')
    }
  }
  return needs
}

/** Merge typed-cast fields (MaxLength, Precision, Format, OptionSet) into base rows. */
async function mergeCasts(runtime, key, env, entity, signal, rows, needs) {
  await Promise.all([...needs].map(async ([cast, fields]) => {
    let data
    try {
      // OptionSet.Options only comes back through $expand (a plain
      // $select=OptionSet returns an empty object), so picklist casts ask for
      // LogicalName + expanded OptionSet; scalar casts ask for their fields.
      const withOptions = fields.includes('OptionSet')
      const reply = await runtime.gateway.request(key, env, {
        method: 'GET',
        path: `EntityDefinitions(LogicalName='${entity.replace(/'/g, "''")}')/Attributes/Microsoft.Dynamics.CRM.${cast}`,
        query: withOptions ? { $select: 'LogicalName', $expand: 'OptionSet' } : { $select: fields },
        capability: 'metadata.read',
        signal,
        tool: 'dv_diff',
      })
      data = reply?.data
    } catch (error) {
      // A cast the table does not have answers 400/404 and simply contributes
      // nothing. Anything else (429, timeout, 5xx) means the comparison is
      // incomplete and must not read as "no differences".
      if (!/^Dataverse 返回 (400|404)/.test(String(error?.message ?? ''))) {
        throw new DvError(`读取 ${cast} 元数据失败，比较不完整：${error?.message ?? error}`, {
          code: 'diff-incomplete',
          hint: '重试；若持续失败，先用 dv_metadata_read 确认该表的属性可读。',
        })
      }
      return
    }
    for (const row of data?.value ?? []) {
      const name = String(row.LogicalName ?? '').toLowerCase()
      const existing = rows.get(name)
      if (!existing) continue
      const { OptionSet, ...rest } = row
      rows.set(name, { ...existing, ...rest, ...(OptionSet ? { OptionSet } : {}) })
    }
  }))
  return rows
}

/** System views of one table, keyed by lower-case name. */
async function readViews(runtime, key, env, entity, signal) {
  const response = await runtime.gateway.request(key, env, {
    method: 'GET',
    path: 'savedqueries',
    query: {
      $filter: `returnedtypecode eq '${entity.replace(/'/g, "''")}'`,
      $select: 'name,querytype,layoutxml',
    },
    capability: 'metadata.read',
    signal,
    tool: 'dv_diff',
  })
  const map = new Map()
  for (const row of response?.data?.value ?? []) {
    if (row.querytype !== 0) continue
    map.set(String(row.name).toLowerCase(), row)
  }
  return map
}

function parseEntityList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  if (typeof value === 'string' && value.trim()) return value.split(',').map((item) => item.trim()).filter(Boolean)
  return []
}

function fmtValue(value) {
  if (value === null || value === undefined) return '（空）'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

/** Diff one entity's attributes; append readable lines and report whether anything differed. */
function diffEntity(entity, sourceAttrs, targetAttrs, includeOptions, lines, risks) {
  const diff = sortDiff(diffKeyed(sourceAttrs, targetAttrs, ATTRIBUTE_FIELDS))
  let printed = false
  if (diff.onlySource.length || diff.onlyTarget.length || diff.changed.length) {
    lines.push('', `表 ${entity}：`)
    if (diff.onlySource.length) lines.push(`  仅源端有列：${diff.onlySource.join(', ')}`)
    if (diff.onlyTarget.length) lines.push(`  仅目标端有列：${diff.onlyTarget.join(', ')}`)
    for (const { name, fields } of diff.changed) {
      const parts = fields.map((field) => `${field.field} ${fmtValue(field.source)} → ${fmtValue(field.target)}`)
      lines.push(`  列 ${name}：${parts.join('；')}`)
      if (fields.some((field) => field.field === 'AttributeType')) {
        risks.add(`列 ${entity}.${name} 类型不同：导入很可能失败，需先转换数据或重建列。`)
      }
      if (fields.some((field) => field.field === 'RequiredLevel' && field.target === 'ApplicationRequired')) {
        risks.add(`列 ${entity}.${name} 目标必填变严：存量空值会通不过导入。`)
      }
      if (fields.some((field) => field.field === 'MaxLength' && Number(field.target) < Number(field.source))) {
        risks.add(`列 ${entity}.${name} 目标长度变短：超长数据会被截断或导入失败。`)
      }
    }
    printed = true
  }

  if (includeOptions) {
    let optionsPrinted = false
    for (const [name, sourceRow] of sourceAttrs) {
      const targetRow = targetAttrs.get(name)
      if (!targetRow) continue
      if (!PICKLIST_TYPES.has(String(sourceRow.AttributeType)) && !PICKLIST_TYPES.has(String(targetRow.AttributeType))) continue
      const optionDiff = diffOptions(optionValues(sourceRow), optionValues(targetRow))
      if (!optionDiff.missingInTarget.length && !optionDiff.missingInSource.length && !optionDiff.relabeled.length) continue
      if (!printed) lines.push('', `表 ${entity}：`)
      const parts = []
      if (optionDiff.missingInTarget.length) parts.push(`目标缺值 ${optionDiff.missingInTarget.join(', ')}`)
      if (optionDiff.missingInSource.length) parts.push(`源端缺值 ${optionDiff.missingInSource.join(', ')}`)
      if (optionDiff.relabeled.length) parts.push(`标签不同 ${optionDiff.relabeled.map((item) => `${item.value}：${item.source} → ${item.target}`).join('；')}`)
      lines.push(`  选项集 ${name}：${parts.join('；')}`)
      if (optionDiff.missingInTarget.length) risks.add(`选项集 ${entity}.${name} 目标缺值：写入这些值会失败（invalid argument）。`)
      if (optionDiff.missingInSource.length) risks.add(`选项集 ${entity}.${name} 目标多值：源端数据不含这些值，回流时注意映射。`)
      if (optionDiff.relabeled.length) risks.add(`选项集 ${entity}.${name} 标签不一致：值相同标签不同，按业务口径统一。`)
      optionsPrinted = true
    }
    printed = printed || optionsPrinted
  }
  return printed
}

function diffViews(entity, sourceViews, targetViews, lines) {
  const names = new Set([...sourceViews.keys(), ...targetViews.keys()])
  const onlySource = []
  const onlyTarget = []
  const changed = []
  for (const name of names) {
    const source = sourceViews.get(name)
    const target = targetViews.get(name)
    if (source && !target) {
      onlySource.push(source.name)
      continue
    }
    if (target && !source) {
      onlyTarget.push(target.name)
      continue
    }
    const left = viewColumns(source.layoutxml)
    const right = viewColumns(target.layoutxml)
    const added = right.filter((column) => !left.includes(column))
    const removed = left.filter((column) => !right.includes(column))
    if (added.length || removed.length) {
      changed.push({ name: source.name, added, removed })
    }
  }
  if (!onlySource.length && !onlyTarget.length && !changed.length) return false
  lines.push('  视图：')
  if (onlySource.length) lines.push(`    仅源端：${onlySource.sort().join(', ')}`)
  if (onlyTarget.length) lines.push(`    仅目标端：${onlyTarget.sort().join(', ')}`)
  for (const item of changed.sort((a, b) => a.name.localeCompare(b.name))) {
    const parts = []
    if (item.added.length) parts.push(`目标多列 ${item.added.join(', ')}`)
    if (item.removed.length) parts.push(`目标少列 ${item.removed.join(', ')}`)
    lines.push(`    ${item.name}：${parts.join('；')}`)
  }
  return true
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_diff',
    description:
      'Compare metadata between two environments: tables, columns (type / required / length), option set values, '
      + 'and system view columns. Both sides are read inside this one call and only differences are returned, '
      + 'so the raw metadata never floods the context. Read-only (`metadata.read` on both). '
      + 'Give `entity` to compare specific tables; without it only the table list is compared.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'source', 'target'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'compare' },
        source: { type: 'string', description: 'Source environment key (the "what it should be" side).' },
        target: { type: 'string', description: 'Target environment key (the "what is there" side).' },
        entity: { type: 'string', description: 'Table logical name, or comma-separated list, e.g. "account,contact,new_pet".' },
        include: {
          type: 'array',
          items: { type: 'string', enum: ['entities', 'attributes', 'optionsets', 'views'] },
          description: 'What to compare (default: entities + attributes + optionsets).',
        },
        limit: { type: 'integer', description: 'Max tables per call when `entity` holds no list (1-100, default 25).' },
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
      const signal = exec?.signal
      const source = await runtime.findEnv({ environment: args.source })
      const target = await runtime.findEnv({ environment: args.target })
      if (source.key === target.key) {
        throw new DvError('source 与 target 是同一个环境，对照没有意义。', { code: 'bad-args' })
      }
      const requested = parseEntityList(args.entity)
      const include = new Set(args.include ?? ['entities', 'attributes', 'optionsets'])
      const wantAttributes = include.has('attributes') || include.has('optionsets')
      const wantViews = include.has('views')
      const limit = Math.min(Math.max(Number(args.limit ?? 25), 1), 100)

      const sourceEntities = await readEntities(runtime, source.key, source.env, signal)
      const targetEntities = await readEntities(runtime, target.key, target.env, signal)

      const lines = [
        `元数据对照：${source.key}（源） → ${target.key}（目标）`,
        `范围：${[...include].join(', ')}${requested.length ? `；指定表 ${requested.length} 张` : ''}`,
        '',
      ]
      const risks = new Set()

      let known = false
      // --- table list -------------------------------------------------------
      if (include.has('entities')) {
        const entityDiff = sortDiff(diffKeyed(sourceEntities, targetEntities, ENTITY_FIELDS))
        const named = requested.length
          ? {
              onlySource: requested.filter((name) => sourceEntities.has(name.toLowerCase()) && !targetEntities.has(name.toLowerCase())),
              onlyTarget: requested.filter((name) => !sourceEntities.has(name.toLowerCase()) && targetEntities.has(name.toLowerCase())),
              changed: entityDiff.changed.filter((item) => requested.some((name) => name.toLowerCase() === item.name)),
            }
          : entityDiff
        lines.push('表级：')
        const sourceCap = capList(named.onlySource)
        const targetCap = capList(named.onlyTarget)
        lines.push(`  仅源端：${sourceCap.list.join(', ') || '（无）'}${sourceCap.truncated ? ` …共 ${sourceCap.total} 张` : ''}`)
        lines.push(`  仅目标端：${targetCap.list.join(', ') || '（无）'}${targetCap.truncated ? ` …共 ${targetCap.total} 张` : ''}`)
        const changedCap = capList(named.changed)
        for (const item of changedCap.list) {
          lines.push(`  两边都有但不同：${item.name}（${item.fields.map((field) => `${field.field} ${fmtValue(field.source)} → ${fmtValue(field.target)}`).join('；')}）`)
        }
        if (changedCap.truncated) lines.push(`  …还有 ${changedCap.total - changedCap.list.length} 张表的结构差异未列出（用 entity 参数指定表再比）`)
        if (sourceCap.list.length || targetCap.list.length || changedCap.list.length) known = true
        lines.push('')
      }

      // --- per-table details ------------------------------------------------
      if (wantAttributes || wantViews) {
        let entities
        if (requested.length) {
          entities = requested.map((name) => name.toLowerCase()).filter((name) => sourceEntities.has(name) && targetEntities.has(name))
          const missing = requested.filter((name) => !sourceEntities.has(name.toLowerCase()) || !targetEntities.has(name.toLowerCase()))
          if (missing.length) lines.push(`跳过（至少一端没有这张表）：${missing.join(', ')}`)
        } else {
          const shared = [...sourceEntities.keys()].filter((name) => targetEntities.has(name)).sort()
          entities = shared.slice(0, limit)
          if (shared.length > entities.length) {
            lines.push(`注意：只比了前 ${entities.length} 张表（共 ${shared.length} 张同名表）；用 entity 指定其余表，或调大 limit。`)
          }
        }
        lines.push(`逐表对照（${entities.length} 张）：`)
        for (const entity of entities) {
          if (wantAttributes) {
            const [sourceBase, targetBase] = await Promise.all([
              readBaseAttributes(runtime, source.key, source.env, entity, signal),
              readBaseAttributes(runtime, target.key, target.env, entity, signal),
            ])
            const types = new Set([...sourceBase.values(), ...targetBase.values()].map((row) => String(row.AttributeType)))
            const needs = castNeeds(types, include.has('optionsets'))
            const [sourceAttrs, targetAttrs] = await Promise.all([
              mergeCasts(runtime, source.key, source.env, entity, signal, sourceBase, needs),
              mergeCasts(runtime, target.key, target.env, entity, signal, targetBase, needs),
            ])
            if (diffEntity(entity, sourceAttrs, targetAttrs, include.has('optionsets'), lines, risks)) known = true
          }
          if (wantViews) {
            const [sourceViews, targetViews] = await Promise.all([
              readViews(runtime, source.key, source.env, entity, signal),
              readViews(runtime, target.key, target.env, entity, signal),
            ])
            if (diffViews(entity, sourceViews, targetViews, lines)) known = true
          }
        }
        lines.push('')
      }

      // --- verdict ----------------------------------------------------------
      if (risks.size) {
        lines.push('风险（导入/运行前必须处理）：', ...[...risks].map((item) => `  - ${item}`))
      }
      if (!known) {
        lines.push('结论：在本次范围内没有发现结构差异。')
      } else {
        lines.push('结论：存在差异，见上；只读操作，本工具没有修改任何一端。')
      }
      lines.push('注意：display name（显示名）不参与结构比较；托管/非托管层与 ModifiedOn 等易变字段已忽略。')
      return textOut(lines.join('\n'))
    },
  })
}
