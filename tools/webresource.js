/**
 * `dv_webresource` — the code that ships with a solution.
 *
 * Web resources are executable: a script change can break every form that
 * loads it, and that exposure is why this is its own `webresource.write`
 * class instead of riding on `metadata.write`. Reading the text back before an
 * update is the cheap way to avoid re-encoding a large file.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { DvError } from '../lib/errors.js'
import { json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { PREVIEW_MAX_BYTES, writePreviewFile } from '../lib/preview.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'get', 'preview', 'create', 'update', 'publish']
const TYPES = { html: 1, css: 2, js: 3, xml: 4, png: 5, jpg: 6, gif: 7, xsl: 9, ico: 10, svg: 11, resx: 12 }
const TEXT_TYPES = new Set([1, 2, 3, 4, 9, 11, 12])

function typeCode(value) {
  if (value === undefined) return 3
  if (typeof value === 'number') return value
  const code = TYPES[String(value).toLowerCase()]
  if (!code) throw new DvError(`未知 Web 资源类型：${value}`, { code: 'bad-type', hint: `可用：${Object.keys(TYPES).join(', ')}。` })
  return code
}

function assertName(name) {
  const text = String(name ?? '').trim()
  if (!/^[A-Za-z0-9_.\-/]+$/.test(text) || !text.includes('/')) {
    throw new DvError(`Web 资源名不合法：${text}`, { code: 'bad-name', hint: '形如 new_/scripts/app.js（带发布者前缀与斜杠）。' })
  }
  return text
}

async function findByName(runtime, key, env, name) {
  const response = await runtime.gateway.request(key, env, {
    path: 'webresourceset',
    query: { $filter: `name eq '${name.replace(/'/g, "''")}'`, $select: 'webresourceid,name,displayname,webresourcetype' },
    capability: 'metadata.read',
  })
  return response.data?.value?.[0]
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_webresource',
    description:
      'List, read, create, update or publish web resources (JS/HTML/CSS/XML/images). Content is base64 on the wire; '
      + 'pass a local file path or raw text. Needs `webresource.write` to write; publishing needs `solution.write`. '
      + 'Check form scripts with dv_metadata_read resource=forms before changing a shared script.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'name'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        name: { type: 'string', description: 'Unique name, e.g. new_/scripts/app.js (prefix + slash required).' },
        file: { type: 'string', description: 'For create/update: local file whose bytes become the content.' },
        content: { type: 'string', description: 'For create/update: raw text content instead of a file.' },
        displayName: { type: 'string', description: 'Display name.' },
        type: { type: 'string', description: 'Type: js (default), html, css, xml, png, jpg, gif, xsl, ico, svg, resx.' },
        saveTo: { type: 'string', description: 'For get: file path to write the decoded content; default artifacts dir.' },
        publish: { type: 'boolean', description: 'For create/update: publish immediately after the write.' },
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

      if (args.action === 'list') {
        const { value } = await runtime.gateway.getAll(key, env, 'webresourceset', {
          query: {
            $select: 'name,displayname,webresourcetype',
            ...(args.filter ? { $filter: args.filter } : args.name ? { $filter: `contains(name,'${String(args.name).replace(/'/g, "''")}')` } : {}),
            $top: '100',
          },
          maxRecords: 100,
          capability: 'metadata.read',
          signal: exec?.signal,
          tool: 'dv_webresource',
        })
        return textOut(`${value.length} 个 Web 资源\n${table(value, [
          { key: 'name', label: 'name' },
          { key: 'displayname', label: 'display' },
          { key: 'webresourcetype', label: 'type' },
        ])}`)
      }

      if (args.action === 'get') {
        const record = await findByName(runtime, key, env, assertName(args.name))
        if (!record) throw new DvError(`找不到 Web 资源：${args.name}`, { code: 'not-found' })
        const response = await runtime.gateway.request(key, env, {
          path: `webresourceset(${record.webresourceid})`,
          query: { $select: 'content,name,webresourcetype' },
          capability: 'metadata.read',
          signal: exec?.signal,
          tool: 'dv_webresource',
        })
        const base64 = response.data?.content ?? ''
        const bytes = Buffer.from(base64, 'base64')
        const textual = TEXT_TYPES.has(Number(record.webresourcetype))
        if (args.saveTo) {
          const target = resolve(args.saveTo)
          await writeFile(target, bytes)
          return textOut(`已保存 ${record.name}（${bytes.length} 字节）到 ${target}`)
        }
        const text = textual ? bytes.toString('utf8') : `（二进制，${bytes.length} 字节）`
        return textOut(`Web 资源 ${record.name}（type=${record.webresourcetype}，${bytes.length} 字节）\n${text.length > 20000 ? `${text.slice(0, 20000)}\n…（已截断）` : text}`)
      }

      if (args.action === 'preview') {
        assertCapability(config.policy, key, 'webresource.read')
        const record = await findByName(runtime, key, env, assertName(args.name))
        if (!record) throw new DvError(`找不到 Web 资源：${args.name}`, { code: 'not-found' })
        if (Number(record.webresourcetype) !== 1) {
          throw new DvError(`只有 HTML 类型的 Web 资源可以预览：${record.name}`, {
            code: 'preview-unsupported',
            hint: '脚本、样式、图片没有独立可执行的页面；先用 action=get 查看内容。',
          })
        }
        const response = await runtime.gateway.request(key, env, {
          path: `webresourceset(${record.webresourceid})`,
          query: { $select: 'content,name,webresourcetype' },
          capability: 'webresource.read',
          signal: exec?.signal,
          tool: 'dv_webresource',
        })
        const bytes = Buffer.from(response.data?.content ?? '', 'base64')
        if (bytes.length > PREVIEW_MAX_BYTES) {
          throw new DvError(`预览上限 ${PREVIEW_MAX_BYTES / 1024} KB，该资源 ${bytes.length} 字节。`, {
            code: 'too-large',
            hint: '先用 action=get saveTo=<文件> 导出后自己打开。',
          })
        }
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '预览 Web 资源',
          question: `在隔离 iframe 中运行 ${record.name}（${bytes.length} 字节）？`,
          detail: `环境: ${key}（${env.url}）\n预览文件会写在本机数据目录的 previews/ 下。\n限制：脚本以 opaque origin 运行、禁止外部网络请求、禁止表单提交/弹窗/顶层跳转；只显示、不发布、不改动环境。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未生成任何预览。')
        const target = await writePreviewFile({ dataDir: runtime.dataDir, name: record.name, content: bytes.toString('utf8') })
        return textOut(
          `已生成只读预览：${target}\n用浏览器打开该文件即可。脚本运行在隔离 iframe 中，无法访问 DSH 页面、本机文件或外部网络；不会上传到任何地方。`,
        )
      }

      if (args.action === 'create' || args.action === 'update') {
        assertCapability(config.policy, key, 'webresource.write')
        let bytes
        if (args.file) {
          bytes = await readFile(resolve(args.file))
        } else if (args.content !== undefined) {
          bytes = Buffer.from(String(args.content), 'utf8')
        } else {
          throw new DvError('create/update 需要 file 或 content。', { code: 'bad-args' })
        }
        if (bytes.length > 5 * 1024 * 1024) {
          throw new DvError('Web 资源超过 5 MB。', { code: 'too-large', hint: '拆分或改用解决方案导入。' })
        }
        const existing = await findByName(runtime, key, env, assertName(args.name))
        if (args.action === 'create' && existing) {
          throw new DvError(`Web 资源已存在：${args.name}`, { code: 'exists', hint: '改用 action=update。' })
        }
        if (args.action === 'update' && !existing) {
          throw new DvError(`Web 资源不存在：${args.name}`, { code: 'not-found', hint: '改用 action=create。' })
        }
        if (args.publish) assertCapability(config.policy, key, 'solution.write')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `${args.action === 'create' ? '新建' : '更新'} Web 资源`,
          question: `${args.action === 'create' ? '创建' : '覆盖'} ${args.name}（${bytes.length} 字节）到 ${key}？`,
          detail: `环境: ${key}（${env.url}）\n类型: ${typeCode(args.type)}\n${args.publish ? '写入后立即发布。' : '不自动发布。'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未写入任何内容。')

        const body = {
          name: assertName(args.name),
          displayname: args.displayName ?? existing?.displayname ?? args.name,
          webresourcetype: typeCode(args.type ?? existing?.webresourcetype),
          content: bytes.toString('base64'),
        }
        let id
        if (existing) {
          await runtime.gateway.request(key, env, {
            method: 'PATCH',
            path: `webresourceset(${existing.webresourceid})`,
            body,
            capability: 'webresource.write',
            signal: exec?.signal,
            tool: 'dv_webresource',
          })
          id = existing.webresourceid
        } else {
          const created = await runtime.gateway.request(key, env, {
            method: 'POST',
            path: 'webresourceset',
            body,
            headers: { Prefer: 'return=representation' },
            capability: 'webresource.write',
            signal: exec?.signal,
            tool: 'dv_webresource',
          })
          id = created.data?.webresourceid
        }
        if (args.publish) {
          await runtime.gateway.request(key, env, {
            method: 'POST',
            path: 'PublishXml',
            body: { ParameterXml: `<importexportxml><webresources><webresource>${args.name}</webresource></webresources></importexportxml>` },
            capability: 'solution.write',
            signal: exec?.signal,
            tool: 'dv_webresource',
          })
        }
        return textOut(`已${args.action === 'create' ? '创建' : '更新'} ${args.name}${id ? `（${id}）` : ''}${args.publish ? ' 并已发布' : ''}。`)
      }

      if (args.action === 'publish') {
        assertCapability(config.policy, key, 'solution.write')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '发布 Web 资源',
          question: `发布 ${args.name}（${key}）？`,
          detail: '只发布这一个 Web 资源；表单缓存可能仍须用户刷新。',
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'PublishXml',
          body: { ParameterXml: `<importexportxml><webresources><webresource>${assertName(args.name)}</webresource></webresources></importexportxml>` },
          capability: 'solution.write',
          signal: exec?.signal,
          tool: 'dv_webresource',
        })
        return textOut(`已发布 ${args.name}。${json({ ok: true })}`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}
