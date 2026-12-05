/** Small rendering helpers shared by the tools (plain text, no dependencies). */
import { DvError } from './errors.js'

/** Visual width: CJK characters and full-width punctuation count as 2 columns. */
function displayWidth(text) {
  let width = 0
  for (const char of String(text)) {
    const code = char.codePointAt(0) ?? 0
    width += code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf)
      || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe30 && code <= 0xfe4f)
      || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6))
      ? 2
      : 1
  }
  return width
}

function pad(text, width) {
  return `${text}${' '.repeat(Math.max(0, width - displayWidth(text)))}`
}

/**
 * Render rows as an aligned text table.
 * @param rows - array of objects.
 * @param columns - [{ key, label? }] or string keys.
 */
export function table(rows, columns) {
  const cols = columns.map((column) => (typeof column === 'string' ? { key: column } : column))
  const heads = cols.map((column) => column.label ?? column.key)
  const cells = rows.map((row) => cols.map((column) => {
    const value = row?.[column.key]
    if (value === null || value === undefined) return ''
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }))
  const widths = heads.map((head, index) => Math.max(
    displayWidth(head),
    ...cells.map((row) => displayWidth(row[index] ?? '')),
  ))
  const lines = [heads.map((head, index) => pad(head, widths[index])).join('  ')]
  lines.push(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const row of cells) {
    lines.push(row.map((cell, index) => pad(cell, widths[index])).join('  '))
  }
  return lines.join('\n')
}

/** Render a key/value block. */
export function kv(pairs) {
  return Object.entries(pairs)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
    .join('\n')
}

/** Compact JSON with a hard cap so a huge record does not flood the conversation. */
export function json(value, limit = 12000) {
  const text = JSON.stringify(value) ?? ''
  if (text.length <= limit) return text
  const omitted = text.length - limit
  return [
    text.slice(0, limit),
    `…（已截断：完整内容 ${text.length} 字符，此处省略 ${omitted} 字符）`,
    '被截断的部分不会出现在返回里，也不是“下一页”的内容；请用 select/top 收窄或分页读取。',
  ].join('\n')
}

/** First line of a possibly multi-line server message. */
export function firstLine(text, limit = 300) {
  const line = String(text ?? '').split(/\r?\n/)[0]
  return line.length > limit ? `${line.slice(0, limit)}…` : line
}

/**
 * Render a list of records for the model.
 *
 * Default (`summary`) keeps the conversation small: the first `preview` rows
 * plus the real total, so "how many are there" is answered without flooding
 * context. `detail: "full"` prints everything (still capped by {@link json}).
 */
export function listJson(rows, { detail = 'summary', preview = 10 } = {}) {
  const all = Array.isArray(rows) ? rows : []
  if (detail === 'full' || all.length <= preview) return json(all)
  return [
    json(all.slice(0, preview)),
    `…共 ${all.length} 行，已显示前 ${preview} 行；加 detail:"full" 查看全部（仍受返回体积上限保护）。`,
  ].join('\n')
}

/** `field='value'` or a GUID address for one record, rejecting path tricks. */
export function assertRecordKey(value) {
  const key = String(value ?? '').trim()
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(key)) return key
  if (/^[A-Za-z_][A-Za-z0-9_]*='[^'/?&#]*'$/.test(key)) return key
  throw new DvError(`无效的记录地址：${key}`, {
    code: 'bad-id',
    hint: "只接受 GUID 或单个备用键字面量，例如 contoso_code='001'。",
  })
}

/** Entity set / logical name: safe to put in a URL path segment. */
export function assertEntityName(value) {
  const name = String(value ?? '').trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new DvError(`无效的表名：${name}`, {
      code: 'bad-entity',
      hint: '用表逻辑名（account）或集合名（accounts）；不支持斜杠或查询串。',
    })
  }
  return name
}

/** Safe OData identifier (column, relationship, or cast name). */
export function assertIdentifier(value, label = '标识符') {
  const name = String(value ?? '').trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new DvError(`无效的${label}：${name}`, {
      code: 'bad-args',
      hint: '只接受字母、数字与下划线，且以字母或下划线开头（不允许斜杠、#、% 或查询串）。',
    })
  }
  return name
}
