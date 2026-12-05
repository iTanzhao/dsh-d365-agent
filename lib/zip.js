/**
 * Minimal ZIP reader for solution archives.
 *
 * A solution export is a normal ZIP: `solution.xml`, `Customizations.xml`, and
 * optionally `[Content_Types].xml`. We only need entry names and bytes, so this
 * reads the central directory and inflates entries with `zlib` — no dependency
 * on a ZIP library (the plugin ships without node_modules).
 */
import { inflateRawSync } from 'node:zlib'

const EOCD = 0x06054b50
const CEN = 0x02014b50
const LOC = 0x04034b50
const MAX_ENTRY_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_BYTES = 200 * 1024 * 1024

function findEndOfCentralDirectory(buffer) {
  // EOCD is 22 bytes + optional comment; scan the tail.
  const stop = Math.max(0, buffer.length - 22 - 0xffff)
  for (let i = buffer.length - 22; i >= stop; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD) return i
  }
  throw new Error('不是有效的 ZIP 文件（找不到中央目录）。')
}

/**
 * Read a ZIP buffer into a Map of entry name → Buffer.
 * Supports stored (0) and deflate (8) entries; solution archives only use those.
 */
export function readZip(buffer) {
  const eocd = findEndOfCentralDirectory(buffer)
  const count = buffer.readUInt16LE(eocd + 10)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (directoryOffset >= buffer.length) throw new Error('ZIP 中央目录偏移越界。')
  const entries = new Map()
  let offset = directoryOffset
  let totalBytes = 0
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CEN) throw new Error('ZIP 中央目录损坏。')
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    if (offset + 46 + nameLength > buffer.length) throw new Error('ZIP 中央目录项越界。')
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOC) {
      throw new Error(`ZIP 条目 ${name} 本地头损坏。`)
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    if (dataStart + compressedSize > buffer.length) throw new Error(`ZIP 条目 ${name} 数据越界。`)
    if (uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`ZIP 条目 ${name} 超过单文件解压上限（${MAX_ENTRY_BYTES} 字节）。`)
    }
    const data = buffer.subarray(dataStart, dataStart + compressedSize)
    if (!name.endsWith('/')) {
      const inflated = method === 0
        ? data
        : method === 8
          ? inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES })
          : null
      if (inflated) {
        totalBytes += inflated.length
        if (totalBytes > MAX_TOTAL_BYTES) {
          throw new Error(`ZIP 解压总大小超过上限（${MAX_TOTAL_BYTES} 字节）。`)
        }
      }
      entries.set(name, inflated)
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/** Root component type numbers used by solution.xml, as far as we act on them. */
export const COMPONENT_TYPES = {
  1: '表',
  2: '列',
  3: '关系',
  4: '选项值',
  10: '选项集',
  20: '安全角色',
  26: '视图',
  29: '工作流/业务规则',
  31: '报表',
  59: '图表',
  60: '表单',
  62: '站点地图',
  70: '字段安全配置文件',
}

/**
 * Parse `solution.xml` into `{ uniqueName, version, managed, components, missingDependencies }`.
 * Components carry `{ type, id, behavior }` and, for subcomponent behaviors, a hint
 * that the parent table is included whole (behavior 0).
 */
export function parseSolutionXml(xml) {
  const text = String(xml)
  const pick = (pattern) => text.match(pattern)?.[1]?.trim()

  const components = []
  const componentPattern = /<RootComponent\s+([^>]*?)\/?>/g
  let match
  while ((match = componentPattern.exec(text))) {
    const attrs = match[1]
    const type = Number(attrs.match(/type="(\d+)"/)?.[1])
    // Older exports carry `schemaName` instead of (or beside) `id`.
    const id = attrs.match(/id="\{?([0-9a-fA-F-]+)\}?"/)?.[1]?.toLowerCase()
    const schemaName = attrs.match(/schemaName="([^"]*)"/)?.[1]
    const behavior = Number(attrs.match(/behavior="(\d+)"/)?.[1] ?? '0')
    if (Number.isFinite(type) && (id || schemaName)) components.push({ type, id, schemaName, behavior })
  }

  const missingDependencies = []
  const dependencyPattern = /<MissingDependency\s+([^>]*?)\/?>/g
  while ((match = dependencyPattern.exec(text))) {
    const attrs = match[1]
    missingDependencies.push({
      required: attrs.match(/required="(\d+)"/)?.[1],
      dependent: attrs.match(/dependent="(\d+)"/)?.[1],
      requiredType: attrs.match(/requiredType="(\d+)"/)?.[1],
      requiredSchemaName: attrs.match(/requiredSchemaName="([^"]*)"/)?.[1],
    })
  }

  return {
    uniqueName: pick(/<UniqueName>([^<]+)<\/UniqueName>/),
    version: pick(/<Version>([^<]+)<\/Version>/),
    managedText: pick(/<Managed>(\d+)<\/Managed>/),
    components,
    missingDependencies,
  }
}
