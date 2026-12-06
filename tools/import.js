/**
 * `dv_import` — CSV import through the platform's data-import engine, and CSV export.
 *
 * Import is the platform's own pipeline (Import → ImportMap → ColumnMappings →
 * ImportFile → ParseImport → TransformImport → ImportRecordsImport), not a row
 * loop: the platform validates, resolves lookups by name, and reports per-row
 * failures in ImportLog. The file content is sent as plain CSV text (the server
 * stores it base64 internally — sending base64 parses into one column).
 *
 * `plan-import` builds the plan and a preview; `execute` confirms, runs the
 * pipeline, and reports counts. `status` reads one import's file + failures so a
 * failed batch is explainable without guessing. `export` writes CSV for a query.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { Buffer } from 'node:buffer'
import { DvError } from '../lib/errors.js'
import { assertEntityName, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { claimPlan, createPlan, finishPlan, loadPlan } from '../lib/plans.js'
import { resolveEntitySet } from '../lib/entity-set.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['plan-import', 'execute', 'status', 'export']
const MAX_BYTES = 5 * 1024 * 1024
const MAX_EXPORT = 5000
const JOB_TIMEOUT_MS = 60 * 1000
const JOB_POLL_MS = 1500
const STATUS = { 0: '已提交', 1: '解析中', 2: '转换中', 3: '导入中', 4: '完成', 5: '失败' }
const PROCESSING = { 1: '已提交', 2: '解析中', 3: '已解析', 4: '转换中', 5: '已转换', 6: '转换失败', 7: '导入中', 8: '部分成功', 9: '成功', 10: '失败' }

function call(runtime, key, env, options) {
  return runtime.gateway.request(key, env, { tool: 'dv_import', ...options })
}

/**
 * Count CSV data rows. Splitting on newlines is wrong the moment a quoted field
 * contains one, so the reader is a small state machine: a newline ends a record
 * only while outside quotes, and `""` is an escaped quote.
 */
function csvRecords(csv) {
  const text = String(csv).replace(/^\uFEFF/, '')
  const records = []
  let current = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        current += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1
      if (current.trim() !== '') records.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current.trim() !== '') records.push(current)
  return records
}

function csvRows(csv) {
  const records = csvRecords(csv)
  return { header: records[0] ?? '', rows: Math.max(0, records.length - 1), sample: records.slice(1, 3) }
}

function parseCsvHeader(header) {
  const columns = String(header).split(',').map((item) => item.trim().replace(/^"|"$/g, ''))
  if (columns.length === 0 || columns.some((item) => !item)) {
    throw new DvError('CSV 表头有空列。', { code: 'import-bad-csv', hint: '第一行应为列名，例如 name,telephone1。' })
  }
  const seen = new Set()
  for (const column of columns) {
    if (seen.has(column)) throw new DvError(`CSV 表头重复：${column}`, { code: 'import-bad-csv' })
    seen.add(column)
  }
  return columns
}

function normalizeMapping(args, columns) {
  const mapping = args.mapping && typeof args.mapping === 'object' ? args.mapping : {}
  const result = {}
  for (const column of columns) {
    const target = String(mapping[column] ?? column).toLowerCase()
    if (!/^[a-z][a-z0-9_]*$/.test(target)) {
      throw new DvError(`列 ${column} 的目标属性名不合法：${target}`, {
        code: 'import-bad-mapping',
        hint: '目标属性用逻辑名，例如 name / description / new_note。',
      })
    }
    result[column] = target
  }
  return result
}

async function objectTypeCode(runtime, key, env, entity, signal) {
  const response = await call(runtime, key, env, {
    method: 'GET',
    path: `EntityDefinitions(LogicalName='${assertEntityName(entity)}')`,
    query: { $select: 'ObjectTypeCode' },
    capability: 'metadata.read',
    signal,
  })
  const code = response?.data?.ObjectTypeCode
  if (typeof code !== 'number') {
    throw new DvError(`读不到 ${entity} 的对象类型码。`, { code: 'metadata-missing', hint: '确认表名；或用 dv_metadata_read entities 查。' })
  }
  return code
}

/** Wait for one platform async job; returns the completed job or null on timeout. */
async function waitJob(runtime, key, env, jobId, signal) {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DvError('已取消。', { code: 'aborted' })
    await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS))
    const response = await call(runtime, key, env, {
      method: 'GET',
      path: `asyncoperations(${jobId})`,
      query: { $select: 'statecode,statuscode,friendlymessage' },
      capability: 'data.read',
      signal,
    })
    const job = response?.data ?? {}
    if (job.statecode === 3) return job
  }
  return null
}

function jobIdOf(response) {
  return response?.data?.AsyncOperationId ?? response?.data?.asyncoperationid
}

async function runStep(runtime, key, env, step, context, signal) {
  const response = await call(runtime, key, env, {
    method: 'POST',
    path: step.path,
    body: step.body ?? {},
    headers: { Prefer: 'return=representation' },
    capability: 'data.write',
    signal,
  })
  const jobId = jobIdOf(response)
  // No job id, or a job still running after the timeout: the step's outcome is
  // unknown. Continuing anyway used to end with "导入完成" while the platform
  // was still working; stop here and say so instead.
  if (!jobId) {
    throw new DvError(`未确认「${step.label}」完成：平台没有返回作业 id，导入状态未知。`, {
      code: 'import-pending',
      hint: `不要重复执行同一计划。用 dv_import action=status importId=${context.importId} 查看是否真的导入了。`,
    })
  }
  const job = await waitJob(runtime, key, env, jobId, signal)
  if (!job) {
    throw new DvError(`「${step.label}」在 ${Math.round(JOB_TIMEOUT_MS / 1000)} 秒内没有完成，导入状态未知。`, {
      code: 'import-pending',
      hint: `用 dv_import action=status importId=${context.importId} 查看进度；不要重复执行同一计划。`,
    })
  }
  if (job.statuscode !== 30) {
    throw new DvError(`${step.label} 失败：${job.friendlymessage || `状态码 ${job.statuscode}`}`, {
      code: 'import-step-failed',
      hint: '用 dv_import action=status 看该 importId 的逐行失败原因；未成功的记录没有写入。',
    })
  }
  return job
}

async function executePipeline(runtime, key, env, plan, signal) {
  const { entity, csv, mapping, mode } = plan.payload
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
  const importName = `dsh-agent-import-${stamp}`
  const typeCode = await objectTypeCode(runtime, key, env, entity, signal)

  const created = await call(runtime, key, env, {
    method: 'POST',
    path: 'imports',
    body: { name: importName, modecode: mode === 'update' ? 1 : 0, isimport: true },
    headers: { Prefer: 'return=representation' },
    capability: 'data.write',
    signal,
  })
  const importId = created?.data?.importid
  if (!importId) throw new DvError('创建导入记录失败。', { code: 'import-create-failed' })

  const map = await call(runtime, key, env, {
    method: 'POST',
    path: 'importmaps',
    body: { name: `${importName}-map`, source: 'dsh-agent', entitiesperfile: 1, importmaptype: 1, targetentity: typeCode },
    headers: { Prefer: 'return=representation' },
    capability: 'data.write',
    signal,
  })
  const mapId = map?.data?.importmapid
  if (!mapId) throw new DvError('创建导入映射失败。', { code: 'import-create-failed' })

  for (const [source, target] of Object.entries(mapping)) {
    await call(runtime, key, env, {
      method: 'POST',
      path: 'columnmappings',
      body: {
        sourceattributename: source,
        targetattributename: target,
        targetentityname: assertEntityName(entity),
        sourceentityname: assertEntityName(entity),
        processcode: 1,
        'importmapid@odata.bind': `importmaps(${mapId})`,
      },
      headers: { Prefer: 'return=representation' },
      capability: 'data.write',
      signal,
    })
  }

  const file = await call(runtime, key, env, {
    method: 'POST',
    path: 'importfiles',
    body: {
      name: `${importName}.csv`,
      source: `${importName}.csv`,
      'importid@odata.bind': `imports(${importId})`,
      'importmapid@odata.bind': `importmaps(${mapId})`,
      sourceentityname: assertEntityName(entity),
      targetentityname: assertEntityName(entity),
      filetypecode: 0,
      fielddelimitercode: 2,
      datadelimitercode: 1,
      isfirstrowheader: true,
      usesystemmap: Boolean(plan.payload.useSystemMap),
      processcode: 1,
      upsertmodecode: mode === 'update' ? 1 : 0,
      size: String(Buffer.byteLength(csv, 'utf8')),
      content: csv,
    },
    headers: { Prefer: 'return=representation' },
    capability: 'data.write',
    signal,
  })
  const fileId = file?.data?.importfileid
  if (!fileId) throw new DvError('创建导入文件失败。', { code: 'import-create-failed' })

  const context = { importId }
  await runStep(runtime, key, env, { label: '解析(ParseImport)', path: `imports(${importId})/Microsoft.Dynamics.CRM.ParseImport`, body: {} }, context, signal)
  await runStep(runtime, key, env, { label: '转换(TransformImport)', path: 'TransformImport', body: { ImportId: importId } }, context, signal)
  await runStep(runtime, key, env, { label: '导入记录(ImportRecordsImport)', path: `imports(${importId})/Microsoft.Dynamics.CRM.ImportRecordsImport`, body: {} }, context, signal)

  const fileRow = await call(runtime, key, env, {
    method: 'GET',
    path: `importfiles(${fileId})`,
    query: { $select: 'statuscode,processingstatus,totalcount,successcount,failurecount,partialfailurecount' },
    capability: 'data.read',
    signal,
  })
  const counts = fileRow?.data ?? {}
  return { importId, fileId, counts, name: importName }
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_import',
    description:
      'CSV import / export through the platform data-import engine: plan-import (preview, no write), '
      + 'execute (confirm, then ParseImport → TransformImport → ImportRecordsImport, counts reported), '
      + 'status (one import\'s file row and per-row failures), export (query to CSV). '
      + 'Import writes business records, so it needs `data.write`; status/export need `data.read`; '
      + 'resolving the entity set also reads `metadata.read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        entity: { type: 'string', description: 'Target table logical name (plan-import/execute/export).' },
        path: { type: 'string', description: 'CSV file path (host) for plan-import; or export destination.' },
        content: { type: 'string', description: 'Inline CSV text for plan-import (header row + data rows).' },
        mapping: { type: 'object', description: 'Column map { "CSV header": "target logical name" }; default uses header as logical name.' },
        mode: { type: 'string', enum: ['create', 'update'], description: 'Import mode (default create).' },
        planId: { type: 'string', description: 'For execute: id returned by plan-import.' },
        importId: { type: 'string', description: 'For status: import id.' },
        fileId: { type: 'string', description: 'For status: import file id (optional).' },
        select: { type: 'string', description: 'For export: comma-separated columns.' },
        filter: { type: 'string', description: 'For export: OData $filter.' },
        orderby: { type: 'string', description: 'For export: OData $orderby.' },
        top: { type: 'integer', description: `For export: rows (default 500, max ${MAX_EXPORT}).` },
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
      const signal = exec?.signal
      const config = await runtime.cfg()

      if (args.action === 'plan-import') {
        const entity = assertEntityName(args.entity)
        let csv = args.content
        if (!csv && args.path) {
          try {
            csv = await readFile(args.path, 'utf8')
          } catch (error) {
            throw new DvError(`读不到 CSV 文件 ${args.path}（${error?.code ?? error?.message}）。`, {
              code: 'import-file-unreadable',
              hint: '把 CSV 内容直接放进 content，或确认路径。',
            })
          }
        }
        if (!csv) throw new DvError('plan-import 需要 content 或 path。', { code: 'bad-args' })
        if (Buffer.byteLength(csv, 'utf8') > MAX_BYTES) {
          throw new DvError(`CSV 超过 ${MAX_BYTES / 1024 / 1024} MB。`, { code: 'import-too-large', hint: '拆成多个文件分批导入。' })
        }
        const { header, rows, sample } = csvRows(csv)
        const columns = parseCsvHeader(header)
        const mapping = normalizeMapping(args, columns)
        const mode = args.mode === 'update' ? 'update' : 'create'
        const plan = await createPlan(runtime, {
          kind: 'import-csv',
          envKey: key,
          envUrl: env.url,
          payload: { entity, csv, mapping, mode },
        })
        return textOut([
          `计划 ${plan.id}：向 ${key} 的 ${entity} ${mode === 'update' ? '更新' : '创建'} ${rows} 条记录。`,
          `列：${columns.join(', ')}`,
          `映射：${Object.entries(mapping).map(([from, to]) => `${from}→${to}`).join('，')}`,
          `前 2 行：\n${sample.join('\n')}`,
          '尚未导入。用户确认后用 dv_import action=execute、planId 执行（10 分钟内有效）。',
        ].join('\n'))
      }

      if (args.action === 'execute') {
        if (!args.planId) throw new DvError('execute 需要 planId。', { code: 'bad-args' })
        const plan = await loadPlan(runtime, args.planId)
        assertCapability(config.policy, key, 'data.write')
        const rows = csvRows(plan.payload.csv).rows
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `执行 CSV 导入 ${plan.id}`,
          question: `把 ${rows} 条记录${plan.payload.mode === 'update' ? '更新到' : '导入到'} ${key}（${env.url}）的 ${plan.payload.entity}？`,
          detail: `计划：${plan.id}（载荷摘要 ${plan.hash.slice(0, 12)}）\n列映射：${Object.entries(plan.payload.mapping).map(([from, to]) => `${from}→${to}`).join('，')}\n导入由平台引擎执行；逐行失败不写入，可在 status 里查看原因。`,
          exec,
        })
        if (!confirmed) return textOut(`已取消执行 ${plan.id}，未导入任何内容。`)

        // Claim after approval: the plan may have expired, been cancelled, or
        // been taken while the card was open.
        const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'import-csv' })
        try {
          const result = await executePipeline(runtime, key, env, claimed, signal)
          await finishPlan(runtime, claimed, 'executed', result)
          const c = result.counts
          return textOut([
            `导入完成：${result.name}`,
            `目标：${key} / ${claimed.payload.entity}（${claimed.payload.mode}）`,
            `结果：共 ${c.totalcount ?? '?'}，成功 ${c.successcount ?? 0}，失败 ${c.failurecount ?? 0}，部分失败 ${c.partialfailurecount ?? 0}`,
            `状态：${STATUS[c.statuscode] ?? c.statuscode} / ${PROCESSING[c.processingstatus] ?? c.processingstatus}`,
            `importId: ${result.importId}`,
            `importFileId: ${result.fileId}`,
            (c.failurecount ?? 0) > 0 ? '有失败行：用 dv_import action=status importId 看逐行原因。' : '',
          ].filter(Boolean).join('\n'))
        } catch (error) {
          await finishPlan(runtime, claimed, 'unknown', { error: error?.message ?? String(error) })
          throw error
        }
      }

      if (args.action === 'status') {
        assertCapability(config.policy, key, 'data.read')
        const importId = args.importId
        if (!importId) throw new DvError('status 需要 importId。', { code: 'bad-args' })
        const row = await call(runtime, key, env, {
          method: 'GET',
          path: `imports(${importId})`,
          query: { $select: 'name,statuscode,modecode,createdon' },
          capability: 'data.read',
          signal,
        })
        const files = await call(runtime, key, env, {
          method: 'GET',
          path: 'importfiles',
          query: {
            $select: 'name,statuscode,processingstatus,totalcount,successcount,failurecount,partialfailurecount',
            $filter: `_importid_value eq ${importId}`,
          },
          capability: 'data.read',
          signal,
        })
        const lines = [
          `导入 ${row?.data?.name ?? importId}：${STATUS[row?.data?.statuscode] ?? row?.data?.statuscode}（${row?.data?.modecode === 1 ? '更新' : '创建'}）`,
        ]
        for (const file of files?.data?.value ?? []) {
          lines.push(`文件 ${file.name}：${PROCESSING[file.processingstatus] ?? file.processingstatus}，总 ${file.totalcount}，成功 ${file.successcount}，失败 ${file.failurecount}`)
          const failures = await call(runtime, key, env, {
            method: 'GET',
            path: 'importlogs',
            query: {
              $select: 'errordescription,errornumber,linenumber',
              $filter: `_importfileid_value eq ${file.importfileid}`,
              $top: 5,
            },
            capability: 'data.read',
            signal,
          })
          for (const failure of failures?.data?.value ?? []) {
            lines.push(`  行 ${failure.linenumber ?? '?'}：${failure.errordescription ?? failure.errornumber}`)
          }
        }
        return textOut(lines.join('\n'))
      }

      if (args.action === 'export') {
        assertCapability(config.policy, key, 'data.read')
        const entity = assertEntityName(args.entity)
        const set = await resolveEntitySet(runtime, key, env, entity, { signal, tool: 'dv_import' })
        const top = Math.min(Math.max(Number(args.top) || 500, 1), MAX_EXPORT)
        const query = {}
        if (args.select) query.$select = args.select
        if (args.filter) query.$filter = args.filter
        if (args.orderby) query.$orderby = args.orderby
        // Follow pages: a single `$top` request silently returns a short result
        // when the server's page size is smaller than the requested export.
        const page = await runtime.gateway.getAll(key, env, set, {
          query,
          maxRecords: top,
          capability: 'data.read',
          signal,
          tool: 'dv_import',
        })
        const rows = page.value
        const incomplete = page.truncated
        const cells = new Set()
        for (const row of rows) {
          for (const name of Object.keys(row)) {
            if (!String(name).startsWith('@')) cells.add(name)
          }
        }
        const columns = [...cells]
        const esc = (value) => {
          const text = value === null || value === undefined ? '' : String(value)
          return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
        }
        const csv = [columns.join(','), ...rows.map((row) => columns.map((name) => esc(row[name])).join(','))].join('\r\n')
        const warning = incomplete
          ? `\n注意：只导出了前 ${rows.length} 行（服务端还有更多，本次上限 ${top}）；结果不完整，请收窄 filter 或分批导出。`
          : ''
        if (args.path) {
          await writeFile(args.path, csv, 'utf8')
          return textOut(`已导出 ${rows.length} 行 × ${columns.length} 列到 ${args.path}${warning}`)
        }
        return textOut(`导出 ${rows.length} 行（未写文件，可直接保存或传 path）${warning}：\n${csv}`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action', hint: `可用：${ACTIONS.join(', ')}。` })
    },
  })
}
