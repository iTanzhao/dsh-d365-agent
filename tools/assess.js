/**
 * `dv_assess` — what will happen if this solution is imported here?
 *
 * Read-only preview. It exports (or reads) the solution archive, parses
 * `solution.xml`, and checks the components that can be verified locally:
 * tables and columns by MetadataId. Everything else is listed as "not verified
 * locally" instead of being guessed — an assessment that silently assumes the
 * rest is fine is worse than no assessment.
 */
import { readFile } from 'node:fs/promises'

import { DvError } from '../lib/errors.js'
import { textOut } from '../lib/tool-runtime.js'
import { COMPONENT_TYPES, parseSolutionXml, readZip } from '../lib/zip.js'
import { byLogicalName } from '../lib/compare.js'

const ACTIONS = ['plan']

function componentLabel(type) {
  return COMPONENT_TYPES[type] ?? `类型 ${type}`
}

async function exportSolution(runtime, key, env, solution, signal) {
  const response = await runtime.gateway.request(key, env, {
    method: 'POST',
    path: 'ExportSolution',
    body: { SolutionName: solution, Managed: false },
    capability: 'solution.write',
    signal,
    tool: 'dv_assess',
  })
  const base64 = response.data?.ExportSolutionFile
  if (!base64) throw new DvError('ExportSolution 没有返回文件。', { code: 'export-failed' })
  return Buffer.from(base64, 'base64')
}

/** Entity logical names in the target, keyed by MetadataId (lower-case GUID). */
async function targetEntities(runtime, key, env, signal) {
  const response = await runtime.gateway.request(key, env, {
    method: 'GET',
    path: 'EntityDefinitions',
    query: { $select: 'LogicalName,SchemaName,MetadataId,IsCustomEntity,PrimaryIdAttribute' },
    capability: 'metadata.read',
    signal,
    tool: 'dv_assess',
  })
  const byId = new Map()
  for (const row of response?.data?.value ?? []) {
    if (row.MetadataId) byId.set(String(row.MetadataId).toLowerCase(), row)
  }
  return byId
}

/** Attribute rows of one table, keyed by MetadataId. */
async function targetAttributes(runtime, key, env, entity, signal) {
  const response = await runtime.gateway.request(key, env, {
    method: 'GET',
    path: `EntityDefinitions(LogicalName='${entity.replace(/'/g, "''")}')/Attributes`,
    query: { $select: 'LogicalName,SchemaName,AttributeType,RequiredLevel,MetadataId' },
    capability: 'metadata.read',
    signal,
    tool: 'dv_assess',
  })
  const map = new Map()
  for (const row of response?.data?.value ?? []) {
    if (row.MetadataId) map.set(String(row.MetadataId).toLowerCase(), row)
  }
  return map
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_assess',
    description:
      'Preview what importing a solution into an environment would change: components it carries, which tables/columns '
      + 'are missing there, and missing dependencies. It reads the real archive (exported from `source`, or the local '
      + '`file`) and checks tables/columns by MetadataId. Read-only: nothing is imported and nothing is written. '
      + 'It is not a Solution Checker and does not predict data errors.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'solution', 'target'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'plan' },
        solution: { type: 'string', description: 'Solution unique name, e.g. new_Acceptance.' },
        target: { type: 'string', description: 'Environment key the solution would be imported into.' },
        source: { type: 'string', description: 'Environment key to export the solution from (default: target — a self-check).' },
        file: { type: 'string', description: 'Existing solution .zip to assess instead of exporting.' },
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
      const target = await runtime.findEnv({ environment: args.target })
      const source = args.source ? await runtime.findEnv({ environment: args.source }) : target
      const solution = String(args.solution ?? '').trim()
      if (!solution) throw new DvError('需要 solution。', { code: 'bad-args' })

      const bytes = args.file
        ? await readFile(args.file)
        : await exportSolution(runtime, source.key, source.env, solution, signal)
      const entries = readZip(bytes)
      const solutionXml = entries.get('solution.xml')
      if (!solutionXml) throw new DvError('压缩包里没有 solution.xml，不是解决方案包。', { code: 'bad-archive' })
      const parsed = parseSolutionXml(solutionXml.toString('utf8'))
      const managed = parsed.managedText === '1'

      const entities = await targetEntities(runtime, target.key, target.env, signal)

      // Group components by type; verify tables/columns locally.
      const byType = new Map()
      for (const component of parsed.components) {
        if (!byType.has(component.type)) byType.set(component.type, [])
        byType.get(component.type).push(component)
      }

      const entityComponents = byType.get(1) ?? []
      const missingEntities = []
      const presentEntities = []
      for (const component of entityComponents) {
        const row = component.id
          ? entities.get(component.id)
          : [...entities.values()].find((item) => component.schemaName
            && String(item.SchemaName).toLowerCase() === String(component.schemaName).toLowerCase())
        if (row) presentEntities.push(row.LogicalName)
        else missingEntities.push(component.id ?? component.schemaName)
      }

      // Columns: match MetadataId (or SchemaName when the export only carries
      // schemaName) against the attributes of the tables that already exist here.
      const columnComponents = byType.get(2) ?? []
      const foundColumns = []
      let missingColumns = []
      if (columnComponents.length && presentEntities.length) {
        const byId = new Map()
        const bySchema = new Map()
        for (const component of columnComponents) {
          if (component.id) byId.set(component.id, component)
          if (component.schemaName) bySchema.set(String(component.schemaName).toLowerCase(), component)
        }
        await Promise.all(presentEntities.map(async (entity) => {
          const rows = await targetAttributes(runtime, target.key, target.env, entity, signal)
          for (const row of rows.values()) {
            const schema = String(row.SchemaName ?? '').toLowerCase()
            if (byId.has(String(row.MetadataId).toLowerCase()) || bySchema.has(schema)) {
              foundColumns.push(`${entity}.${row.LogicalName}`)
              byId.delete(String(row.MetadataId).toLowerCase())
              bySchema.delete(schema)
            }
          }
        }))
        missingColumns = [...byId.values(), ...bySchema.values()].map((component) => component.id ?? component.schemaName)
      } else if (columnComponents.length) {
        missingColumns = columnComponents.map((component) => component.id ?? component.schemaName)
      }

      const lines = [
        `导入预演：${solution} → ${target.key}`,
        `来源：${args.file ? `本地文件 ${args.file}` : `${source.key} 导出（${bytes.length} 字节）`}`,
        `版本：${parsed.version ?? '未知'}；类型：${managed ? '托管（不可直接改）' : '非托管'}`,
        '',
      ]

      const counts = [...byType].map(([type, list]) => `${componentLabel(type)} ${list.length}`)
      lines.push(`组件：${parsed.components.length} 个（${counts.join('，') || '空'}）`)
      if (entityComponents.length) {
        lines.push(`表：目标已有 ${presentEntities.length} 张，缺 ${missingEntities.length} 张`)
        if (presentEntities.length) lines.push(`  已有：${presentEntities.slice(0, 20).join(', ')}${presentEntities.length > 20 ? ` …共 ${presentEntities.length}` : ''}`)
        if (missingEntities.length) lines.push(`  缺失（导入会新建）：${missingEntities.slice(0, 20).join(', ')}${missingEntities.length > 20 ? ` …共 ${missingEntities.length}` : ''}`)
      }

      const columnsIncluded = columnComponents.length > 0
      if (columnsIncluded) {
        lines.push(`列：目标已有 ${foundColumns.length} 个，缺 ${missingColumns.length} 个${missingColumns.length ? '（导入会新建；找不到所属表的按 id 列出）' : ''}`)
        if (foundColumns.length) lines.push(`  已有：${foundColumns.slice(0, 20).join(', ')}${foundColumns.length > 20 ? ` …共 ${foundColumns.length}` : ''}`)
        if (missingColumns.length) lines.push(`  缺失：${missingColumns.slice(0, 20).join(', ')}${missingColumns.length > 20 ? ` …共 ${missingColumns.length}` : ''}`)
      }

      const unverified = [...byType.keys()].filter((type) => type !== 1 && type !== 2)
      if (unverified.length) {
        lines.push(`未在本地核对（这些组件类型需要额外读取，未做猜测）：${unverified.map((type) => `${componentLabel(type)} ${byType.get(type).length}`).join('，')}`)
      }

      if (parsed.missingDependencies.length) {
        lines.push('', '包内声明缺失依赖（导入时平台会报缺）：')
        for (const item of parsed.missingDependencies.slice(0, 10)) {
          lines.push(`  - requiredType ${item.requiredType ?? '?'}：${item.requiredSchemaName ?? item.required ?? '未命名'}`)
        }
      }

      lines.push('')
      const risky = missingEntities.length > 0 || missingColumns.length > 0
      lines.push(`结论：${risky ? '目标环境缺依赖，直接导入会新建缺失的表/列（可能失败或产生分叉）' : '在已核对的范围内没有发现缺失的表/列'}。`)
      if (managed) lines.push('注意：这是托管解决方案，导入只会被 Microsoft 接受覆盖，不能在这里直接改。')
      lines.push('注意：本工具只预演结构与依赖；不预测数据错误、不校验 JS/流程逻辑、不替代 Solution Checker；没有导入任何东西。')
      return textOut(lines.join('\n'))
    },
  })
}
