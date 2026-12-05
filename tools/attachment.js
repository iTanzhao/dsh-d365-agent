/**
 * `dv_attachment` — files that hang off a record.
 *
 * Two very different APIs share one idea ("a file attached to a row"):
 *
 *  - Notes (`annotation`) are rows: the bytes live in a base64 `document`
 *    column, so upload is one POST and download is `GET …/document/$value`.
 *  - File / image columns are *not* columns you can write: the record holds a
 *    file id, the bytes move through `PATCH …/{column}` with
 *    `Content-Type: application/octet-stream` and `x-ms-file-name`, and there
 *    is a paired `{column}_name` string column for the display name (single
 *    request path; chunked transfer is deliberately not implemented).
 *    Download is `GET …/{column}/$value`; delete is `DELETE …/{column}`.
 *
 * Bytes never enter the model: upload reads a local file, download writes one,
 * and only the path + size come back as text. Attachments can be large, so the
 * gateway is asked for raw bodies and `binary` responses rather than JSON.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertIdentifier, assertRecordKey, json, table } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'download', 'upload', 'delete']
const MAX_BYTES = 100 * 1024 * 1024

const MIME = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.html': 'text/html',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.msg': 'application/vnd.ms-outlook',
}

function mimeOf(fileName) {
  return MIME[extname(String(fileName)).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * File / image columns of a table.
 *
 * Typed cast segments (`Attributes/Microsoft.Dynamics.CRM.FileAttributeMetadata`)
 * are the reliable way to ask for these; a plain `Attributes?$filter=` on
 * `AttributeTypeName` is rejected with `Condition specified on property
 * AttributeTypeName of type AttributeMetadata is invalid` (0x80044183), and
 * `MaxSizeInKB` is not on the base AttributeMetadata type at all.
 */
async function fileColumns(runtime, key, env, entity, signal) {
  const base = {
    path: `EntityDefinitions(LogicalName='${entity}')/Attributes`,
    capability: 'metadata.read',
    signal,
    tool: 'dv_attachment',
  }
  const byCast = async (cast) => {
    const response = await runtime.gateway.request(key, env, {
      ...base,
      path: `${base.path}/${cast}`,
      query: { $select: 'LogicalName' },
    })
    return (response.data?.value ?? []).map((row) => ({ LogicalName: row.LogicalName }))
  }
  try {
    const [files, images] = await Promise.all([
      byCast('Microsoft.Dynamics.CRM.FileAttributeMetadata'),
      byCast('Microsoft.Dynamics.CRM.ImageAttributeMetadata'),
    ])
    return [...files, ...images]
  } catch (error) {
    // Very old / locked-down orgs may not expose the cast segments; list and filter locally.
    const response = await runtime.gateway.request(key, env, {
      ...base,
      query: { $select: 'LogicalName,AttributeTypeName' },
    })
    return (response.data?.value ?? []).filter((row) => {
      const type = row.AttributeTypeName?.Value ?? row['AttributeTypeName/Value']
      return type === 'FileAttributeMetadata' || type === 'ImageAttributeMetadata'
    })
  }
}

async function readAnnotation(runtime, key, env, annotationId, signal) {
  const response = await runtime.gateway.request(key, env, {
    path: `annotations(${annotationId})`,
    query: { $select: 'annotationid,filename,mimetype,filesize,subject,createdon' },
    capability: 'data.read',
    signal,
    tool: 'dv_attachment',
  })
  return response.data ?? {}
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_attachment',
    description:
      'Manage files attached to a record: notes attachments (annotation) and file/image columns. `list` shows both; '
      + '`download` saves the bytes to a local path; `upload` reads a local file and attaches it (always confirms); '
      + '`delete` removes an attachment. Note that bytes are never written inline in this tool: pass `file` for uploads '
      + 'and `saveTo` for downloads. Needs `data.read`; upload/delete need `data.write` / `data.delete`; '
      + 'resolving the entity set also reads `metadata.read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity', 'id'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'list | download | upload | delete.' },
        entity: { type: 'string', description: 'Table logical name (account).' },
        id: { type: 'string', description: 'Record GUID.' },
        column: { type: 'string', description: 'For file/image columns: the column logical name.' },
        annotationId: { type: 'string', description: 'For note attachments: the annotation row GUID.' },
        file: { type: 'string', description: 'For upload: local file path to read.' },
        fileName: { type: 'string', description: 'For upload: display name (defaults to the local file name).' },
        mimeType: { type: 'string', description: 'For upload: MIME type (guessed from the extension when omitted).' },
        subject: { type: 'string', description: 'For upload: note subject.' },
        saveTo: { type: 'string', description: 'For download: local path to write (defaults to attachments/<name>).' },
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
      const entity = String(args.entity).toLowerCase()
      const set = await resolveEntitySet(runtime, key, env, entity, { signal, tool: 'dv_attachment' })
      const recordId = assertRecordKey(args.id)

      if (args.action === 'list') {
        const columns = await fileColumns(runtime, key, env, entity, signal)
        const notes = await runtime.gateway.request(key, env, {
          path: 'annotations',
          query: {
            $filter: `_objectid_value eq ${recordId} and isdocument eq true`,
            $select: 'annotationid,filename,mimetype,filesize,subject,createdon',
            $orderby: 'createdon desc',
          },
          capability: 'data.read',
          signal,
          tool: 'dv_attachment',
        })
        const notesRows = (notes.data?.value ?? []).map((row) => ({
          kind: 'note',
          name: row.filename ?? '(未命名)',
          size: row.filesize,
          mime: row.mimetype,
          id: row.annotationid,
          created: row.createdon,
        }))

        const fileRows = []
        if (columns.length > 0) {
          const select = [...columns.map((column) => column.LogicalName), ...columns.map((column) => `${column.LogicalName}_name`)]
          const record = await runtime.gateway.request(key, env, {
            path: `${set}(${recordId})`,
            query: { $select: select.join(',') },
            capability: 'data.read',
            signal,
            tool: 'dv_attachment',
          })
          for (const column of columns) {
            const value = record.data?.[column.LogicalName]
            if (value === null || value === undefined) continue
            fileRows.push({
              kind: 'column',
              name: record.data?.[`${column.LogicalName}_name`] ?? column.LogicalName,
              size: '',
              mime: '',
              id: column.LogicalName,
              created: '',
            })
          }
        }

        const rows = [...notesRows, ...fileRows]
        if (rows.length === 0) {
          return textOut(`${set}(${recordId})：没有附件或文件列内容。`)
        }
        return textOut([
          `${set}(${recordId})：${rows.length} 个文件`,
          table(rows, [
            { key: 'kind', label: '来源' },
            { key: 'name', label: '名称' },
            { key: 'size', label: '大小' },
            { key: 'mime', label: '类型' },
            { key: 'created', label: '创建时间' },
            { key: 'id', label: 'id / 列名' },
          ]),
          '\ndownload 用 annotationId（note）或 column（文件列）；upload 传 file 路径。',
        ].join('\n'))
      }

      if (args.action === 'download') {
        if (!args.annotationId && !args.column) {
          throw new DvError('download 需要 annotationId 或 column。', { code: 'bad-args', hint: '先 list 看有哪些附件。' })
        }
        let bytes
        let fileName
        if (args.annotationId) {
          const annotationId = assertRecordKey(args.annotationId)
          const row = await readAnnotation(runtime, key, env, annotationId, signal)
          fileName = row.filename ?? `${annotationId}.bin`
          // Notes keep bytes in a base64 string column: `$value` returns the
          // base64 text itself, not the raw bytes (unlike file columns).
          const response = await runtime.gateway.request(key, env, {
            path: `annotations(${annotationId})/documentbody/$value`,
            capability: 'data.read',
            signal,
            tool: 'dv_attachment',
          })
          bytes = Buffer.from(String(response.text ?? ''), 'base64')
        } else {
          const column = assertIdentifier(args.column, 'column')
          const response = await runtime.gateway.request(key, env, {
            path: `${set}(${recordId})/${column}/$value`,
            capability: 'data.read',
            signal,
            binary: true,
            tool: 'dv_attachment',
          })
          bytes = response.data
          // The response header `x-ms-file-name` is mojibake for non-ASCII
          // names, so prefer the stored `<column>_name` value when present.
          let storedName
          try {
            const row = await runtime.gateway.request(key, env, {
              path: `${set}(${recordId})`,
              query: { $select: `${column}_name` },
              capability: 'data.read',
              signal,
              tool: 'dv_attachment',
            })
            storedName = row.data?.[`${column}_name`]
          } catch {
            storedName = undefined
          }
          fileName = storedName || response.headers?.get?.('x-ms-file-name') || `${column}.bin`
        }
        if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
          throw new DvError('下载结果为空。', { code: 'empty', hint: '该附件/文件列当前没有内容。' })
        }
        const safeRemoteName = basename(String(fileName ?? 'download.bin').replace(/[\\/]/g, '_')) || 'download.bin'
        const target = resolve(args.saveTo ?? join('attachments', safeRemoteName))
        await mkdir(resolve(target, '..'), { recursive: true })
        await writeFile(target, bytes)
        return textOut(`已下载 ${safeRemoteName}（${bytes.length} 字节）到 ${target}`)
      }

      if (args.action === 'upload') {
        if (!args.file) throw new DvError('upload 需要 file（本地文件路径）。', { code: 'bad-args' })
        const source = resolve(args.file)
        const bytes = await readFile(source)
        if (bytes.length > MAX_BYTES) {
          throw new DvError(`文件超过 ${Math.round(MAX_BYTES / 1024 / 1024)} MB。`, {
            code: 'too-large',
            hint: '单请求上传上限约 128 MB；更大的分块上传未实现。',
          })
        }
        const fileName = args.fileName ?? source.split(/[\\/]/).pop()
        const mimeType = args.mimeType ?? mimeOf(fileName)
        const isColumn = Boolean(args.column)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: isColumn ? '上传到文件列' : '添加备注附件',
          question: `把 ${fileName}（${bytes.length} 字节）附加到 ${set}(${recordId})${isColumn ? ` 的 ${args.column}` : ''}？`,
          detail: [
            `环境：${key}（${env.url}）`,
            `类型：${mimeType}`,
            isColumn ? '文件列：写入后旧内容被替换（单请求 PUT/PATCH 语义）。' : '备注附件：新增一条 annotation，不覆盖旧附件。',
          ].join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消，未写入任何内容。')

        if (isColumn) {
          const column = assertIdentifier(args.column, 'column')
          await runtime.gateway.request(key, env, {
            method: 'PATCH',
            path: `${set}(${recordId})/${column}`,
            query: { 'x-ms-file-name': fileName },
            rawBody: bytes,
            headers: { 'Content-Type': 'application/octet-stream', 'If-None-Match': 'null' },
            capability: 'data.write',
            signal,
            tool: 'dv_attachment',
          })
          return textOut(`已上传 ${fileName}（${bytes.length} 字节）到 ${set}(${recordId}).${args.column}。`)
        }
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'annotations',
          body: {
            filename: fileName,
            mimetype: mimeType,
            subject: args.subject ?? fileName,
            isdocument: true,
            documentbody: bytes.toString('base64'),
            // `objectid` is polymorphic: the bind key must name the target table.
            [`objectid_${entity}@odata.bind`]: `${set}(${recordId})`,
          },
          capability: 'data.write',
          signal,
          tool: 'dv_attachment',
        })
        return textOut(`已添加备注附件 ${fileName}（${bytes.length} 字节）到 ${set}(${recordId})。`)
      }

      if (args.action === 'delete') {
        if (!args.annotationId && !args.column) {
          throw new DvError('delete 需要 annotationId 或 column。', { code: 'bad-args' })
        }
        const column = args.column ? assertIdentifier(args.column, 'column') : undefined
        const target = args.annotationId ? `annotations(${assertRecordKey(args.annotationId)})` : `${set}(${recordId})/${column}`
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '删除附件',
          question: args.annotationId ? '删除这条备注附件？' : `清空 ${set}(${recordId}).${column} 的文件内容？`,
          detail: [
            `环境：${key}（${env.url}）`,
            args.annotationId ? '备注记录会被删除。' : '文件列内容会被清空（列与记录保留）。',
          ].join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'DELETE',
          path: target,
          capability: 'data.delete',
          signal,
          tool: 'dv_attachment',
        })
        return textOut(`已删除${args.annotationId ? '备注附件' : ` ${args.column} 的文件内容`}。`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action', hint: `可用：${ACTIONS.join(', ')}。` })
    },
  })
}
