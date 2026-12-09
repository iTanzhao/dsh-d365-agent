/**
 * OData filter / orderby → the FetchXML a view actually stores.
 *
 * A view's query lives in `savedqueries.fetchxml`, so "edit the view's filter"
 * means rewriting that XML. Callers think in the same OData syntax every other
 * read tool accepts, so this module translates the small, unambiguous subset:
 * `field op value` joined by `and` / `or`, where op is eq/ne/gt/ge/lt/le and the
 * value is a quoted string, a number, true/false or null. Anything else is
 * refused by name rather than guessed at — a silently dropped condition would
 * change what users see in the app.
 *
 * Only the root entity is touched: a fetchxml view may carry `<link-entity>`
 * joins whose filters must not be replaced by a caller's one-liner.
 */

const OPS = ['eq', 'ne', 'gt', 'ge', 'lt', 'le']

const NOT_SUPPORTED =
  'filter 只支持 `列 op 值`（eq/ne/gt/ge/lt/le）用 and / or 连接；函数、括号分组、link-entity 字段请直接改 fetchxml。'

function xmlEsc(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Split on a logical keyword while respecting single-quoted literals. */
function splitLogical(text, keyword) {
  const parts = []
  let start = 0
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === "'") quoted = !quoted
    if (quoted) continue
    const slice = text.slice(index, index + keyword.length)
    if (slice.toLowerCase() !== keyword) continue
    parts.push(text.slice(start, index))
    start = index + keyword.length
    index += keyword.length - 1
  }
  parts.push(text.slice(start))
  return parts.map((part) => part.trim()).filter(Boolean)
}

function literal(raw) {
  const text = String(raw ?? '').trim()
  if (/^null$/i.test(text)) return { kind: 'null' }
  if (/^'(.*)'$/s.test(text) || /^"(.*)"$/s.test(text)) {
    return { kind: 'value', value: text.slice(1, -1).replace(/''/g, "'") }
  }
  if (/^(true|false)$/i.test(text)) return { kind: 'value', value: /^true$/i.test(text) ? '1' : '0' }
  return { kind: 'value', value: text }
}

/** One `field op value` condition. Throws on anything outside the subset. */
export function condition(field, op, raw) {
  const attribute = String(field ?? '').trim()
  const operator = String(op ?? '').trim().toLowerCase()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(attribute)) {
    throw new Error(`不认识的条件字段：${field}。${NOT_SUPPORTED}`)
  }
  if (!OPS.includes(operator)) {
    throw new Error(`只支持 eq/ne/gt/ge/lt/le，收到 ${op}。${NOT_SUPPORTED}`)
  }
  const value = literal(raw)
  if (value.kind === 'null') return `<condition attribute="${attribute}" operator="null" />`
  return `<condition attribute="${attribute}" operator="${operator}" value="${xmlEsc(value.value)}" />`
}

function parseLeaf(text) {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)\s+(eq|ne|gt|ge|lt|le)\s+(.+)$/i.exec(text)
  if (match) return condition(match[1], match[2], match[3])
  const bare = /^([A-Za-z_][A-Za-z0-9_]*)\s+null$/i.exec(text)
  if (bare) return `<condition attribute="${bare[1]}" operator="null" />`
  throw new Error(`看不懂的条件：${text}。${NOT_SUPPORTED}`)
}

function andGroup(text) {
  const parts = splitLogical(text, ' and ')
  return `<filter type="and">${parts.map(parseLeaf).join('')}</filter>`
}

/** Build the `<filter>` element for an OData filter expression (`and` binds tighter than `or`). */
export function buildFilter(filter) {
  const text = String(filter ?? '').trim()
  if (!text) return ''
  const orParts = splitLogical(text, ' or ')
  if (orParts.length > 1) {
    return `<filter type="or">${orParts.map((part) => andGroup(part)).join('')}</filter>`
  }
  return andGroup(text)
}

/** Span of the root `<entity>` element, so nested link-entity filters are never rewritten. */
export function rootEntitySpan(xml) {
  const open = /<entity\s+[^>]*>/.exec(xml)
  if (!open) return null
  const token = /<\/?entity\b[^>]*>/g
  token.lastIndex = open.index
  let depth = 0
  let match
  while ((match = token.exec(xml))) {
    depth += match[0].startsWith('</') ? -1 : 1
    if (depth === 0) return { start: open.index, headEnd: open.index + open[0].length, end: match.index + match[0].length }
  }
  return null
}

function firstLinkEntity(xml, span) {
  const index = xml.indexOf('<link-entity', span.headEnd)
  return index < 0 || index > span.end ? span.end : index
}

/** Remove the root entity's first `<tag>` block (self-closing or paired). */
function removeRootBlock(xml, span, tag) {
  const open = new RegExp(`<${tag}\\b[^>]*?(/?)>`, 'g')
  open.lastIndex = span.headEnd
  const match = open.exec(xml)
  if (!match || match.index >= firstLinkEntity(xml, span)) return { xml, found: false }
  if (match[1] === '/') return { xml: xml.slice(0, match.index) + xml.slice(match.index + match[0].length), found: true }
  const close = xml.indexOf(`</${tag}>`, match.index + match[0].length)
  if (close < 0) return { xml, found: false }
  return { xml: xml.slice(0, match.index) + xml.slice(close + `</${tag}>`.length), found: true }
}

/** Insert right after the last `<attribute/>` of the root entity, before any link-entity. */
function insertRootBlock(xml, block) {
  if (!block) return xml
  const span = rootEntitySpan(xml)
  if (!span) return xml
  const limit = firstLinkEntity(xml, span)
  const attribute = /<attribute\b[^>]*\/>/g
  let at = span.headEnd
  let match
  while ((match = attribute.exec(xml)) && match.index < limit) at = match.index + match[0].length
  return xml.slice(0, at) + block + xml.slice(at)
}

function buildOrders(orderby) {
  return String(orderby ?? '').split(',').map((item) => item.trim()).filter(Boolean).map((item) => {
    const [field, direction] = item.split(/\s+/)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(field ?? '')) throw new Error(`不认识的排序字段：${item}`)
    return `<order attribute="${field}" descending="${/^desc$/i.test(direction ?? '') ? 'true' : 'false'}" />`
  }).join('')
}

/**
 * Rewrite the root entity's filter and order in place.
 *
 * `filter` replaces the view's existing filter (that is what "edit a view's
 * filter" means); `orderby` replaces its sort order, written as `field` or
 * `field desc`, comma separated. Both are optional and independent.
 */
export function applyViewQuery(fetchXml, { filter, orderby, entity } = {}) {
  let xml = String(fetchXml ?? '').trim()
  if (!xml) throw new Error('视图没有 fetchxml，无法改过滤条件：先给它一个 fetchxml。')
  const first = rootEntitySpan(xml)
  if (!first) throw new Error('fetchxml 里没有 <entity>，无法改过滤条件。')
  const entityName = /<entity\s+name="([^"]+)"/.exec(xml.slice(first.start))?.[1]
  if (entity && entityName && String(entity).toLowerCase() !== entityName.toLowerCase()) {
    throw new Error(`fetchxml 的根表是 ${entityName}，不是 ${entity}：没有改写。`)
  }

  if (filter) {
    xml = removeRootBlock(xml, rootEntitySpan(xml), 'filter').xml
    xml = insertRootBlock(xml, buildFilter(filter))
  }
  if (orderby) {
    xml = removeRootBlock(xml, rootEntitySpan(xml), 'order').xml
    xml = insertRootBlock(xml, buildOrders(orderby))
  }
  return xml
}

/** Human-readable summary for the confirmation card. */
export function describeQuery({ filter, orderby }) {
  const bits = []
  if (filter) bits.push(`过滤：${filter}`)
  if (orderby) bits.push(`排序：${orderby}`)
  return bits.join('；')
}
