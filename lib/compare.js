/**
 * Metadata comparison engine shared by `dv_diff` and `dv_assess`.
 *
 * Everything here is normalization and set work: the raw metadata rows never
 * reach the model, only the differences this module derives. The rules are
 * deliberately explicit so a "no difference" report means something:
 *
 * - rows are keyed by LogicalName (case-insensitive), never by display name;
 * - volatile fields (ModifiedOn, VersionNumber, MetadataId, IsManaged) are
 *   never compared — they differ on every environment by construction;
 * - display names are reported separately as "label drift" and never count as
 *   a structural difference;
 * - option set values compare as a value→label map, not by ordering.
 */

/** Fields compared for an entity row. */
export const ENTITY_FIELDS = ['SchemaName', 'EntitySetName', 'PrimaryIdAttribute', 'IsCustomEntity', 'ObjectTypeCode']

/** Fields compared for an attribute row (stable across environments). */
export const ATTRIBUTE_FIELDS = [
  'SchemaName',
  'AttributeType',
  'IsCustomAttribute',
  'RequiredLevel',
  'MaxLength',
  'Precision',
  'Format',
  'IsPrimaryId',
  'IsValidForCreate',
  'IsValidForUpdate',
  'IsValidForRead',
  'AttributeOf',
]

/** Reduce a metadata value to something comparable across JSON shapes. */
export function normalizeValue(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'object') {
    if ('Value' in value) return normalizeValue(value.Value)
    return JSON.stringify(value)
  }
  return value
}

export function pick(row, fields) {
  const out = {}
  for (const field of fields) {
    if (row[field] !== undefined) out[field] = normalizeValue(row[field])
  }
  return out
}

/** Index rows by lower-cased logical name. */
export function byLogicalName(rows) {
  const map = new Map()
  for (const row of rows ?? []) {
    const key = String(row.LogicalName ?? row.logicalname ?? '').toLowerCase()
    if (key) map.set(key, row)
  }
  return map
}

/**
 * Diff two keyed collections.
 * Returns `{ onlySource, onlyTarget, changed }` where changed entries carry
 * `{ name, fields: [{ field, source, target }] }`.
 */
export function diffKeyed(sourceMap, targetMap, fields) {
  const onlySource = []
  const onlyTarget = []
  const changed = []
  for (const [name, sourceRow] of sourceMap) {
    const targetRow = targetMap.get(name)
    if (!targetRow) {
      onlySource.push(name)
      continue
    }
    const left = pick(sourceRow, fields)
    const right = pick(targetRow, fields)
    const diffs = []
    for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
      const a = left[field] ?? null
      const b = right[field] ?? null
      if (a !== b) diffs.push({ field, source: a, target: b })
    }
    if (diffs.length) changed.push({ name, fields: diffs })
  }
  for (const name of targetMap.keys()) {
    if (!sourceMap.has(name)) onlyTarget.push(name)
  }
  return { onlySource, onlyTarget, changed }
}

/** `OptionSet.Options` → sorted `{ value, label }` list (labels kept as-is). */
export function optionValues(attributeRow) {
  const options = attributeRow?.OptionSet?.Options ?? []
  const labels = (option) => {
    const entries = Object.entries(option.Label?.LocalizedLabels ?? {})
    const first = entries.find(([, label]) => label?.Label)?.[1]?.Label
    return first ?? String(option.Value)
  }
  return options
    .map((option) => ({ value: option.Value, label: labels(option) }))
    .sort((a, b) => Number(a.value) - Number(b.value))
}

/** Compare two option value lists: `{ missingInTarget, missingInSource, relabeled }`. */
export function diffOptions(sourceOptions, targetOptions) {
  const source = new Map(sourceOptions.map((item) => [String(item.value), item]))
  const target = new Map(targetOptions.map((item) => [String(item.value), item]))
  const missingInTarget = [...source.keys()].filter((value) => !target.has(value))
  const missingInSource = [...target.keys()].filter((value) => !source.has(value))
  const relabeled = []
  for (const [value, item] of source) {
    const other = target.get(value)
    if (other && other.label !== item.label) relabeled.push({ value, source: item.label, target: other.label })
  }
  return { missingInTarget, missingInSource, relabeled }
}

/** Saved view column set from layoutxml (cell names), sorted; ignore row id/cell widths. */
export function viewColumns(layoutXml) {
  const text = String(layoutXml ?? '')
  if (!text) return []
  const names = [...text.matchAll(/<cell\b[^>]*name="([^"]+)"/g)].map((match) => match[1].toLowerCase())
  return [...new Set(names)].sort()
}

/** Sort a diff object so output is stable across runs. */
export function sortDiff(diff) {
  const byName = (a, b) => String(a).localeCompare(String(b))
  return {
    onlySource: [...diff.onlySource].sort(byName),
    onlyTarget: [...diff.onlyTarget].sort(byName),
    changed: [...diff.changed].sort((a, b) => byName(a.name, b.name)),
  }
}

/** Risk wording for one attribute-level difference. */
export function attributeRisk(field, source, target) {
  if (field === 'AttributeType') return `类型不同（${source} → ${target}）：导入很可能失败，数据需要先转换。`
  if (field === 'MaxLength' && Number(source) > Number(target)) return `目标列变短（${source} → ${target}）：超长数据会被截断或导入失败。`
  if (field === 'RequiredLevel' && target === 'ApplicationRequired') return '目标必填变严：存量空值数据会通不过导入。'
  if (field === 'RequiredLevel' && source === 'ApplicationRequired') return '源端必填、目标不必填：不阻断，但两边规则不一致。'
  return undefined
}

/** Size guard: keep one entity diff readable and the report bounded. */
export function capList(list, limit = 50) {
  if (list.length <= limit) return { list, truncated: false }
  return { list: list.slice(0, limit), truncated: true, total: list.length }
}
