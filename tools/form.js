/**
 * `dv_form` — read a table's forms and edit the main form's fields (add, remove,
 * relabel) through FormXml, then publish.
 *
 * Dataverse has no "add field to form" message: the form is one XML document in
 * `systemforms.formxml` and the only supported write is a PATCH of that document
 * followed by PublishXml. That makes the edit textual by nature, so this tool
 * keeps its surgery narrow and verifies the result by reading the form back:
 *  - add    : insert `<row><cell><control …/></cell></row>` into an existing `<rows>` block
 *  - remove : drop the control, its `<cell>` and its `<row>` when the row becomes empty
 *  - label  : attach/replace a `<labels><label description="…"/>` on the control
 * Anything outside those shapes is refused rather than guessed at.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, kv, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'
import { randomUUID } from 'node:crypto'

const ACTIONS = ['list', 'show', 'update']

const FORM_TYPE = { 2: '主窗体', 6: '卡片', 7: '快速视图', 11: '快速创建', 12: '批量编辑', 13: '读取优化' }

// FormXml control classids are the legacy type ids the client uses to pick a
// renderer; the value only depends on the attribute type. Harvested from
// existing controls when possible, this table is the fallback.
const CLASSID = {
  String: '{4273EDBD-AC1D-40D3-9FB2-095C621B552D}',
  Memo: '{E0DECE4B-6FC8-4A8F-A065-082708572369}',
  Integer: '{C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F}',
  Decimal: '{C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F}',
  Double: '{C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F}',
  BigInt: '{C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F}',
  Money: '{533B9E00-756B-4312-95A0-DC888637AC6A}',
  DateTime: '{5B773807-9FB2-42DB-97C3-7A91EFF8ADFF}',
  Picklist: '{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}',
  State: '{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}',
  Status: '{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}',
  MultiSelectPicklist: '{3EF39988-22BB-4F0B-BBBE-64B5A3748AEE}',
  Lookup: '{270BD3DB-D9AF-4782-9025-509E298DEC0A}',
  Owner: '{270BD3DB-D9AF-4782-9025-509E298DEC0A}',
  Customer: '{270BD3DB-D9AF-4782-9025-509E298DEC0A}',
  Boolean: '{67FAC785-CD58-4F9F-ABB3-4B7DDC6ED5ED}',
  Uniqueidentifier: '{C6D124CA-7EDA-4A60-AEA9-7FB8D318B68F}',
}

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))
const esc = (value) => String(value).replace(/'/g, "''")
const attr = (tag, name) => {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return match ? match[1] : ''
}
const labelOf = (block) => {
  const match = /<label\b[^>]*description="([^"]*)"/.exec(block)
  return match ? match[1] : ''
}

/** Tab → section → rows → cells → controls, for `show` and validation. */
function structure(xml) {
  const tabs = []
  for (const tabMatch of xml.matchAll(/<tab\b([^>]*)>([\s\S]*?)<\/tab>/g)) {
    const tabBody = tabMatch[2]
    const tabName = labelOf(tabBody.split('</labels>')[0] ?? '') || 'General'
    const sections = []
    for (const sectionMatch of tabBody.matchAll(/<section\b([^>]*)>([\s\S]*?)<\/section>/g)) {
      const sectionBody = sectionMatch[2]
      const sectionName = labelOf(sectionBody.split('</labels>')[0] ?? '') || 'General'
      const fields = []
      const rows = []
      for (const rowMatch of sectionBody.matchAll(/<row\b[^>]*>[\s\S]*?<\/row>/g)) {
        for (const cellMatch of rowMatch[0].matchAll(/<cell\b[^>]*>[\s\S]*?<\/cell>/g)) {
          const cellBody = cellMatch[0]
          const control = /<control\b[^>]*datafieldname="([^"]*)"[^>]*>/.exec(cellBody)
          if (!control) continue
          const field = control[1]
          const override = /<control\b[^>]*>([\s\S]*?)<\/control>/.exec(cellBody)
          rows.push({ field, label: override ? labelOf(override[1]) : labelOf(cellBody) })
          fields.push(field)
        }
      }
      sections.push({ name: sectionName, fields })
    }
    tabs.push({ name: tabName, sections })
  }
  return tabs
}

function summarize(xml) {
  const tabs = structure(xml)
  const fields = tabs.flatMap((tab) => tab.sections.flatMap((section) => section.fields))
  return { tabs, fields }
}

function findRowsBlock(xml, sectionId) {
  // A section is addressed by GUID (makers copy that) or by its `name`;
  // accepting both keeps the common "add to the Details section" phrasing working.
  let start = -1
  if (sectionId) {
    const needle = String(sectionId).replace(/[{}]/g, '').toLowerCase()
    for (const match of xml.matchAll(/<section\b[^>]*>/g)) {
      const id = /id="([^"]+)"/.exec(match[0])?.[1]?.replace(/[{}]/g, '').toLowerCase()
      const name = /name="([^"]+)"/.exec(match[0])?.[1]?.toLowerCase()
      if (id === needle || name === needle) {
        start = match.index
        break
      }
    }
  }
  if (sectionId && start < 0) {
    throw new DvError(`找不到 section ${sectionId}，不会退回第一个 section 乱加。`, {
      code: 'bad-section',
      hint: '用 dv_form action=show 看 tab/section 结构；或省略 section 参数加在第一个 section。',
    })
  }
  if (start >= 0) {
    const rowsStart = xml.indexOf('<rows>', start)
    const rowsEnd = xml.indexOf('</rows>', rowsStart)
    if (rowsStart >= 0 && rowsEnd > rowsStart) return { start: rowsStart, end: rowsEnd + '</rows>'.length }
  }
  const rowsStart = xml.indexOf('<rows>')
  const rowsEnd = xml.indexOf('</rows>', rowsStart)
  if (rowsStart < 0 || rowsEnd < 0) {
    throw new DvError('表单里没有 <rows> 结构，不能用 add 修改。', { code: 'bad-form', hint: '该窗体结构可能是卡片/快速视图；请人工在 maker 里加字段。' })
  }
  return { start: rowsStart, end: rowsEnd + '</rows>'.length }
}

function addField(xml, entityAttributes, field, sectionId) {
  const { start } = findRowsBlock(xml, sectionId)
  const attribute = entityAttributes.get(field)
  if (!attribute) throw new DvError(`表上没有字段 ${field}。`, { code: 'bad-args', hint: '先用 dv_metadata_read attributes 核对逻辑名。' })
  if (!attribute.IsValidForRead) throw new DvError(`字段 ${field} 不可读，不能放上表单。`, { code: 'bad-args' })
  const classid = CLASSID[attribute.AttributeType]
  if (!classid) {
    throw new DvError(`不支持自动放上表单的字段类型：${attribute.AttributeType}（${field}）。`, { code: 'bad-args', hint: '请人工在 maker 里加，或在表单上找同类型字段后手工复制其 classid。' })
  }
  const safeField = escapeXmlAttr(field)
  const control = `<row><cell><control id="${safeField}" classid="${classid}" datafieldname="${safeField}" /></cell></row>`
  return xml.slice(0, start + '<rows>'.length) + control + xml.slice(start + '<rows>'.length)
}

function removeField(xml, field) {
  const control = new RegExp(`<control\\b[^>]*datafieldname="${field}"[^>]*/?>(?:[\\s\\S]*?</control>)?`)
  const controlMatch = control.exec(xml)
  if (!controlMatch) return null
  const controlStart = controlMatch.index
  const cellStart = xml.lastIndexOf('<cell', controlStart)
  const cellEnd = xml.indexOf('</cell>', controlStart)
  if (cellStart < 0 || cellEnd < 0) return null
  const rowStart = xml.lastIndexOf('<row', cellStart)
  const rowEnd = xml.indexOf('</row>', cellEnd)
  let start = cellStart
  let end = cellEnd + '</cell>'.length
  if (rowStart >= 0 && rowEnd >= 0) {
    const rowBody = xml.slice(rowStart, rowEnd)
    const cells = (rowBody.match(/<cell\b/g) ?? []).length
    if (cells === 1) {
      start = rowStart
      end = rowEnd + '</row>'.length
    }
  }
  return xml.slice(0, start) + xml.slice(end)
}

function setLabel(xml, field, text) {
  const controlMatch = new RegExp(`<control\\b[^>]*datafieldname="${field}"[^>]*?/?>`).exec(xml)
  if (!controlMatch) throw new DvError(`表单上没有字段 ${field}，无法改标签。`, { code: 'bad-args', hint: '先把字段加进表单，或确认逻辑名。' })
  // The label override belongs to the CELL, not the control: the platform only
  // accepts `<cell id="{…}" labelid="{…}"><labels>…</labels><control …/>`.
  const cellStart = xml.lastIndexOf('<cell', controlMatch.index)
  if (cellStart < 0) throw new DvError('字段不在 cell 里，无法改标签。', { code: 'bad-form' })
  const cellOpenEnd = xml.indexOf('>', cellStart)
  let cellTag = xml.slice(cellStart, cellOpenEnd + 1)
  if (cellTag.endsWith('/>')) throw new DvError('字段所在 cell 是自闭合的，无法改标签。', { code: 'bad-form' })
  const cellBodyEnd = xml.indexOf('</cell>', cellStart)
  if (cellBodyEnd < 0) throw new DvError('字段所在 cell 结构异常，无法改标签。', { code: 'bad-form' })
  const cellBody = xml.slice(cellOpenEnd + 1, cellBodyEnd)
  // Relabeling in one language must not erase the other locales: keep every
  // non-1033 label and replace (or add) only the 1033 entry.
  const kept = []
  for (const match of cellBody.matchAll(/<label\b[^>]*>/g)) {
    const description = attr(match[0], 'description')
    const languagecode = attr(match[0], 'languagecode') || '1033'
    if (!description || languagecode === '1033') continue
    kept.push({ description, languagecode })
  }
  const labelsXml = [
    `<label description="${escapeXmlAttr(text)}" languagecode="1033" />`,
    ...kept.map((item) => `<label description="${escapeXmlAttr(item.description)}" languagecode="${item.languagecode}" />`),
  ].join('')
  const nextBody = /<labels>[\s\S]*?<\/labels>/.test(cellBody)
    ? cellBody.replace(/<labels>[\s\S]*?<\/labels>/, `<labels>${labelsXml}</labels>`)
    : `<labels>${labelsXml}</labels>` + cellBody
  if (!/\sid="/.test(cellTag)) cellTag = cellTag.replace(/>$/, ` id="{${randomUUID()}}">`)
  if (!/\slabelid="/.test(cellTag)) cellTag = cellTag.replace(/>$/, ` labelid="{${randomUUID()}}">`)
  return xml.slice(0, cellStart) + cellTag + nextBody + xml.slice(cellBodyEnd)
}

function escapeXmlAttr(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function cellLabel(xml, field) {
  const controlMatch = new RegExp(`<control\\b[^>]*datafieldname="${field}"[^>]*?/?>`).exec(xml)
  if (!controlMatch) return undefined
  const cellStart = xml.lastIndexOf('<cell', controlMatch.index)
  const cellEnd = xml.indexOf('</cell>', controlMatch.index)
  if (cellStart < 0 || cellEnd < 0) return undefined
  const label = /<label\b[^>]*description="([^"]*)"/.exec(xml.slice(cellStart, cellEnd))
  return label?.[1]
}

/** Tab elements in document order, with their span, for cloning a valid template. */
function tabBlocks(xml) {
  const blocks = []
  for (const match of xml.matchAll(/<tab\b[^>]*>/g)) {
    const end = xml.indexOf('</tab>', match.index)
    if (end < 0) continue
    blocks.push({ start: match.index, end: end + '</tab>'.length, tag: match[0] })
  }
  return blocks
}

/** Match a tab by GUID (with or without braces) or by its XML name, case-insensitively. */
function matchIdentity(tag, ref) {
  const needle = String(ref).replace(/[{}]/g, '').toLowerCase()
  const id = /id="([^"]+)"/.exec(tag)?.[1]?.replace(/[{}]/g, '').toLowerCase()
  const name = /name="([^"]+)"/.exec(tag)?.[1]?.toLowerCase()
  return id === needle || name === needle
}

function assertNewName(name) {
  const text = String(name ?? '').trim()
  if (!/^[a-z][a-z0-9_]*$/.test(text)) {
    throw new DvError(`name 要用小写逻辑名（字母开头，a-z0-9_）：${name}`, { code: 'bad-args' })
  }
  return text
}

/**
 * Clone a real tab/section and give it a new identity.
 *
 * FormXml has dozens of attributes per element and the platform rejects a
 * malformed one, so a new tab/section is built from an existing sibling — its
 * attribute set is valid by construction — with a fresh id/name/label and no
 * cells (an empty container the maker then fills).
 */
function cloneIdentity(block, name, displayName) {
  const openEnd = block.indexOf('>')
  const tag = block.slice(0, openEnd + 1)
  const body = block.slice(openEnd + 1)
  const newTag = tag
    .replace(/\bid="[^"]*"/, `id="{${randomUUID()}}"`)
    .replace(/\bname="[^"]*"/, `name="${escapeXmlAttr(name)}"`)
  const label = `<labels><label description="${escapeXmlAttr(displayName ?? name)}" languagecode="1033" /></labels>`
  const newBody = body
    .replace(/<labels>[\s\S]*?<\/labels>/, label)
    .replace(/<cell\b[^>]*\/>/g, '')
    .replace(/<cell\b[^>]*>[\s\S]*?<\/cell>/g, '')
  return newTag + newBody
}

function addTab(xml, { name, displayName }) {
  const tabsEnd = xml.lastIndexOf('</tabs>')
  if (tabsEnd < 0) throw new DvError('FormXml 里没有 <tabs>，不能加 tab。', { code: 'bad-form', hint: '卡片/快速视图没有 tab 结构，请人工在 maker 里加。' })
  const blocks = tabBlocks(xml)
  if (!blocks.length) throw new DvError('FormXml 里没有可克隆的 <tab>。', { code: 'bad-form' })
  const tab = cloneIdentity(xml.slice(blocks[0].start, blocks[0].end), name, displayName)
  return xml.slice(0, tabsEnd) + tab + xml.slice(tabsEnd)
}

function addSection(xml, { tab, name, displayName }) {
  const blocks = tabBlocks(xml)
  if (!blocks.length) throw new DvError('FormXml 里没有 <tab>，不能加 section。', { code: 'bad-form' })
  const target = tab ? blocks.find((block) => matchIdentity(block.tag, tab)) : blocks[0]
  if (!target) {
    throw new DvError(`找不到 tab ${tab}，不会退回到第一个 tab 乱加。`, {
      code: 'bad-tab',
      hint: '用 dv_form action=show 看 tab 结构（id 或 name），或省略 tab 参数。',
    })
  }
  const tabBody = xml.slice(target.start, target.end)
  const sectionsEnd = tabBody.lastIndexOf('</sections>')
  if (sectionsEnd < 0) throw new DvError(`tab ${tab ?? ''} 里没有 <sections>，不能加 section。`, { code: 'bad-form' })
  const sectionMatch = /<section\b[^>]*>[\s\S]*?<\/section>/.exec(tabBody)
  if (!sectionMatch) throw new DvError(`tab ${tab ?? ''} 里没有可克隆的 <section>。`, { code: 'bad-form' })
  const section = cloneIdentity(sectionMatch[0], name, displayName)
  const insertAt = target.start + sectionsEnd
  const tabName = /name="([^"]+)"/.exec(target.tag)?.[1]
  return { xml: xml.slice(0, insertAt) + section + xml.slice(insertAt), tabName }
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_form',
    description:
      'Read a table\'s forms and edit the MAIN form\'s layout through FormXml (add/remove field, relabel, add tab, add section), '
      + 'then publish. Dataverse has no add-field-to-form message, so this is a text edit of `systemforms.formxml`; '
      + 'unsupported structures are refused. Needs `metadata.write` (publish: `solution.write`).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'list / show / update.' },
        entity: { type: 'string', description: 'Table logical name (required for list; optional filter for show).' },
        id: { type: 'string', description: 'formid GUID (show / update).' },
        name: { type: 'string', description: 'show: exact form name when no id is given. update (add-tab/add-section): the new XML name (lowercase, e.g. lvo_details).' },
        op: { type: 'string', enum: ['add', 'remove', 'label', 'add-tab', 'add-section'], description: 'For update.' },
        fields: { type: 'array', items: { type: 'string' }, description: 'For add/remove: field logical names.' },
        labels: { type: 'array', items: { type: 'string' }, description: 'For label: "field=显示名" pairs.' },
        section: { type: 'string', description: 'For add: target section id (GUID) or name to insert into; default first section.' },
        displayName: { type: 'string', description: 'For add-tab/add-section: the label users see (defaults to name).' },
        tab: { type: 'string', description: 'For add-section: target tab id or name (default first tab).' },
        publish: { type: 'boolean', description: 'Publish after update (default true).' },
        raw: { type: 'boolean', description: 'For show: include the raw FormXml.' },
        top: { type: 'integer', description: 'For list: rows to return (1-100, default 50).' },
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
      const tool = 'dv_form'
      const gateway = runtime.gateway

      if (args.action === 'list') {
        const entity = assertEntityName(args.entity)
        const response = await gateway.request(key, env, {
          method: 'GET',
          path: 'systemforms',
          query: {
            $filter: `objecttypecode eq '${esc(entity)}'`,
            $select: 'formid,name,type,formactivationstate',
            $orderby: 'type asc,name asc',
            $top: Math.min(100, Math.max(1, Number(args.top) || 50)),
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = (response?.data?.value ?? []).map((row) => ({
          name: row.name,
          type: FORM_TYPE[row.type] ?? String(row.type),
          state: row.formactivationstate === 1 ? '已激活' : String(row.formactivationstate ?? ''),
          id: row.formid,
        }))
        if (!rows.length) return textOut(`环境 ${key}：表 ${entity} 没有可列出的窗体。`)
        return textOut(`环境 ${key}：${rows.length} 个窗体\n${table(rows, ['name', 'type', 'state', 'id'])}\n提示：只有主窗体（type=2）能用 update 改字段；卡片/快速视图结构不同。`)
      }

      if (args.action === 'show') {
        if (args.id && !isGuid(args.id)) throw new DvError('id 不是 GUID。', { code: 'bad-args' })
        if (!args.id && !(args.entity && args.name)) {
          throw new DvError('show 需要 id，或 entity + name。', { code: 'bad-args' })
        }
        const response = await gateway.request(key, env, {
          method: 'GET',
          path: 'systemforms',
          query: {
            ...(args.id
              ? { $filter: `formid eq ${args.id}`, $top: 1 }
              : { $filter: `objecttypecode eq '${esc(assertEntityName(args.entity))}' and name eq '${esc(args.name)}'`, $top: 3 }),
            $select: 'formid,name,type,formactivationstate,objecttypecode,formxml',
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = response?.data?.value ?? []
        if (!rows.length) throw new DvError('找不到窗体。', { code: 'form-not-found', hint: '用 dv_form list entity=<表> 看窗体名和 id。' })
        if (rows.length > 1) {
          throw new DvError('窗体名不唯一。', { code: 'ambiguous-form', hint: `改用 id：${rows.map((item) => item.formid).join(' / ')}` })
        }
        const form = rows[0]
        if (!form.formxml) throw new DvError(`窗体 ${form.name} 没有 FormXml（卡片/快速视图可能如此）。`, { code: 'bad-form' })
        const { tabs, fields } = summarize(form.formxml)
        const lines = [
          `环境 ${key}（${env.url}）`,
          kv({
            窗体: form.name,
            类型: FORM_TYPE[form.type] ?? form.type,
            绑定表: form.objecttypecode,
            字段数: fields.length,
            formid: form.formid,
          }),
          '',
          '结构：',
          ...tabs.flatMap((tab) => [
            `  ${tab.name}`,
            ...tab.sections.map((section) => `    ${section.name}：${section.fields.join(', ') || '（空）'}`),
          ]),
        ]
        if (args.raw) lines.push('', 'FormXml：', String(form.formxml).slice(0, 20000))
        return textOut(lines.join('\n'))
      }

      if (args.action === 'update') {
        if (!isGuid(args.id)) throw new DvError('update 需要窗体 id（formid）。', { code: 'bad-args' })
        const op = args.op
        const fields = (args.fields ?? []).map((item) => String(item).trim()).filter(Boolean)
        const labels = (args.labels ?? []).map((item) => {
          const match = /^([^=]+)=(.+)$/.exec(String(item))
          if (!match) throw new DvError(`labels 格式应为 "字段=显示名"：${item}`, { code: 'bad-args' })
          return { field: match[1].trim(), text: match[2].trim() }
        })
        if (op === 'add' && !fields.length) throw new DvError('add 需要 fields。', { code: 'bad-args' })
        if (op === 'remove' && !fields.length) throw new DvError('remove 需要 fields。', { code: 'bad-args' })
        if (op === 'label' && !labels.length) throw new DvError('label 需要 labels。', { code: 'bad-args' })
        if ((op === 'add-tab' || op === 'add-section') && !args.name) {
          throw new DvError(`${op} 需要 name（新 tab/section 的小写逻辑名）。`, { code: 'bad-args', hint: '例：name=lvo_details displayName="明细信息"。' })
        }

        assertCapability(config.policy, key, 'metadata.write')
        const response = await gateway.request(key, env, {
          method: 'GET',
          path: `systemforms(${args.id})`,
          query: { $select: 'formid,name,type,objecttypecode,formxml' },
          capability: 'data.read',
          signal,
          tool,
        })
        const form = response?.data
        if (!form?.formid) throw new DvError('找不到窗体。', { code: 'form-not-found' })
        if (form.type !== 2) throw new DvError(`窗体 ${form.name} 不是主窗体（type=${form.type}），不支持自动编辑。`, { code: 'bad-form', hint: '只在主窗体上改字段；卡片/快速视图结构不同。' })

        const attributes = await entityAttributes(gateway, key, env, form.objecttypecode, signal, tool)
        const before = summarize(form.formxml)
        const present = new Set(before.fields)

        let xml = form.formxml
        const added = []
        const removed = []
        const relabeled = []
        const addedTabs = []
        const addedSections = []
        let already = []
        if (op === 'add-tab' || op === 'add-section') {
          const name = assertNewName(args.name)
          const displayName = String(args.displayName ?? name).trim() || name
          if (op === 'add-tab') {
            xml = addTab(xml, { name, displayName })
            addedTabs.push(`${displayName}（${name}）`)
          } else {
            const result = addSection(xml, { tab: args.tab, name, displayName })
            xml = result.xml
            addedSections.push(`${displayName}（${name}）@${result.tabName ?? args.tab ?? '第一个 tab'}`)
          }
        } else if (op === 'add') {
          const missing = fields.filter((field) => !attributes.has(field))
          if (missing.length) throw new DvError(`表上没有字段：${missing.join(', ')}`, { code: 'bad-args', hint: '先用 dv_metadata_read attributes 核对逻辑名。' })
          already = fields.filter((field) => present.has(field))
          for (const field of fields) {
            if (present.has(field)) continue
            xml = addField(xml, attributes, field, args.section)
            added.push(field)
          }
          if (!added.length) {
            return textOut(already.length
              ? `未修改：字段已在表单上（${already.join(', ')}）。`
              : '未修改：没有可加入的字段。')
          }
        } else if (op === 'remove') {
          for (const field of fields) {
            if (!present.has(field)) continue
            const next = removeField(xml, field)
            if (!next) continue
            xml = next
            removed.push(field)
          }
          if (!removed.length) return textOut(`未修改：表单上没有这些字段（${fields.join(', ')}）。`)
        } else {
          for (const item of labels) {
            if (!present.has(item.field)) throw new DvError(`表单上没有字段 ${item.field}，无法改标签。`, { code: 'bad-args' })
            xml = setLabel(xml, item.field, item.text)
            relabeled.push(`${item.field}=${item.text}`)
          }
        }

        if (xml === form.formxml) return textOut('未修改：没有任何变化。')

        const after = summarize(xml)
        // Publishing is a second capability: check it before asking, not after
        // the form was already patched (a late denial leaves a saved-but-unpublished form).
        if (args.publish !== false) assertCapability(config.policy, key, 'solution.write')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '修改窗体',
          question: `修改「${form.name}」（${form.objecttypecode}）？`,
          detail: [
            `环境：${key}（${env.url}）`,
            `窗体：${form.name}（formid ${form.formid}）`,
            '',
            added.length ? `加入字段：${added.join(', ')}` : '',
            addedTabs.length ? `新增 tab：${addedTabs.join('、')}` : '',
            addedSections.length ? `新增 section：${addedSections.join('、')}` : '',
            already.length ? `已在表单上（未重复加）：${already.join(', ')}` : '',
            removed.length ? `移除字段：${removed.join(', ')}` : '',
            relabeled.length ? `改显示名：${relabeled.join(', ')}` : '',
            `字段数：${before.fields.length} → ${after.fields.length}`,
            '',
            args.publish === false ? '本次不发布（publish=false）。' : '执行后会发布该表，所有用户看到新窗体。',
          ].filter(Boolean).join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消，未修改窗体。')

        await gateway.request(key, env, {
          method: 'PATCH',
          path: `systemforms(${form.formid})`,
          body: { formxml: xml },
          headers: { 'If-Match': '*' },
          capability: 'metadata.write',
          signal,
          tool,
        })
        let published = false
        if (args.publish !== false) {
          assertCapability(config.policy, key, 'solution.write')
          await gateway.request(key, env, {
            method: 'POST',
            path: 'PublishXml',
            body: { ParameterXml: `<importexportxml><entities><entity>${form.objecttypecode}</entity></entities></importexportxml>` },
            capability: 'solution.write',
            signal,
            tool,
          })
          published = true
        }
        // The platform can serve a stale form for a moment after PATCH+publish,
        // so verification polls briefly instead of reading once and crying wolf.
        const expectedLabels = relabeled.map((entry) => {
          const index = entry.indexOf('=')
          return { field: entry.slice(0, index), text: entry.slice(index + 1) }
        })
        let savedXml = ''
        for (let attempt = 0; attempt < 6; attempt += 1) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, 1500))
          const verify = await gateway.request(key, env, {
            method: 'GET',
            path: `systemforms(${form.formid})`,
            query: { $select: 'formxml' },
            capability: 'data.read',
            signal,
            tool,
          })
          savedXml = verify?.data?.formxml ?? ''
          const currentFields = new Set(summarize(savedXml).fields)
          const fieldsOk = added.every((field) => currentFields.has(field)) && removed.every((field) => !currentFields.has(field))
          const labelsOk = expectedLabels.every((item) => cellLabel(savedXml, item.field) === item.text)
          if (fieldsOk && labelsOk) break
        }
        const saved = summarize(savedXml)
        const savedFields = new Set(saved.fields)
        const confirmedChanges = [...added.filter((field) => savedFields.has(field)), ...removed.filter((field) => !savedFields.has(field))]
        const problems = [
          ...added.filter((field) => !savedFields.has(field)),
          ...removed.filter((field) => savedFields.has(field)),
          ...expectedLabels.filter((item) => cellLabel(savedXml, item.field) !== item.text).map((item) => `${item.field} 的显示名（读回为 ${cellLabel(savedXml, item.field) ?? '空'}）`),
        ]
        return textOut([
          `已保存窗体「${form.name}」${published ? '并已发布' : '（未发布）'}：`,
          added.length ? `  加入：${added.join(', ')}` : '',
          addedTabs.length ? `  新增 tab：${addedTabs.join('、')}` : '',
          addedSections.length ? `  新增 section：${addedSections.join('、')}` : '',
          removed.length ? `  移除：${removed.join(', ')}` : '',
          relabeled.length ? `  改显示名：${relabeled.join(', ')}` : '',
          `  字段数：${before.fields.length} → ${saved.fields.length}`,
          problems.length ? `  注意：读回后与预期不一致（${problems.join(', ')}），请人工核对。` : '',
          '  下一步：刷新应用或点一次发布看效果；窗体缓存可能几分钟。',
        ].filter(Boolean).join('\n'))
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}

async function entityAttributes(gateway, key, env, entity, signal, tool) {
  const response = await gateway.request(key, env, {
    method: 'GET',
    path: `EntityDefinitions(LogicalName='${esc(entity)}')/Attributes`,
    query: {
      $select: 'LogicalName,AttributeType,IsValidForRead,IsValidForCreate,IsValidForUpdate,IsValidForForm',
    },
    capability: 'metadata.read',
    signal,
    tool,
  })
  const map = new Map()
  for (const row of response?.data?.value ?? []) map.set(row.LogicalName, row)
  return map
}
