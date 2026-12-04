/**
 * `dv_pluginreg` — read the plug-in registration: assemblies, types, steps, images.
 *
 * This is the other half of "why did nothing happen after save": `dv_diag` shows
 * what a step did when it ran, this tool shows whether a step is registered at
 * all, on which message/table, in which stage, with which filtering attributes.
 * Read-only for now — changing a step is a `plugin.write` class this plugin does
 * not expose yet, and a wrong filtering-attribute edit silently disables a step.
 *
 * The registration is four tables: pluginassemblies → plugintypes → steps →
 * stepimages. Steps point at plugintypes (the event handler), sdkmessages (the
 * message) and sdkmessagefilters (the table the message runs on), which is why a
 * step row alone never names its table: it has to be expanded.
 */
import { DvError } from '../lib/errors.js'
import { table, kv, firstLine } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['assemblies', 'types', 'steps', 'step']

const ISOLATION = { 1: '沙箱', 2: '无沙箱' }
const SOURCE = { 0: '数据库', 1: '磁盘', 2: 'GAC', 3: 'Azure Web App' }
const STAGE = { 10: '预验证', 20: '预操作', 40: '后操作' }
const MODE = { 0: '同步', 1: '异步' }
const IMAGE = { 0: '预映像', 1: '后映像', 2: '两者' }
const DEPLOY = { 0: '服务器', 1: 'Outlook', 2: '两者' }

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))
const esc = (value) => String(value).replace(/'/g, "''")

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_pluginreg',
    description:
      'Read plug-in registration: assemblies, plug-in types, SDK message processing steps and step images. '
      + 'List steps by message/table/type/stage, or show one step with its filtering attributes, configuration '
      + 'and images. Read-only (`plugin.write` is not exposed yet). Needs `data.read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'assemblies / types / steps / step.' },
        id: { type: 'string', description: 'Row GUID for step (or assembly/type when listing one).' },
        name: { type: 'string', description: 'Name filter (contains for lists, exact for step).' },
        assembly: { type: 'string', description: 'Assembly name (contains filter).' },
        typename: { type: 'string', description: 'Plug-in class name (contains filter).' },
        message: { type: 'string', description: 'SDK message name, e.g. Create / Update.' },
        entity: { type: 'string', description: 'Table the message runs on, e.g. account.' },
        stage: { type: 'string', enum: ['prevalidation', 'preoperation', 'postoperation'], description: 'Pipeline stage filter.' },
        mode: { type: 'string', enum: ['sync', 'async'], description: 'Execution mode filter.' },
        workflowactivity: { type: 'boolean', description: 'For types: only workflow activities.' },
        top: { type: 'integer', description: 'Rows to return (1-200, default 20).' },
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
      const tool = 'dv_pluginreg'
      const top = Math.min(200, Math.max(1, Number(args.top) || 20))

      if (args.action === 'assemblies') {
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'pluginassemblies',
          query: {
            ...(args.name || args.assembly ? { $filter: `contains(name,'${esc(args.assembly ?? args.name)}')` } : {}),
            $select: 'pluginassemblyid,name,version,isolationmode,sourcetype,modifiedon',
            $orderby: 'name asc',
            $top: top,
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = (response?.data?.value ?? []).map((row) => ({
          name: row.name,
          version: row.version,
          isolation: ISOLATION[row.isolationmode] ?? row.isolationmode,
          source: SOURCE[row.sourcetype] ?? row.sourcetype,
          modified: String(row.modifiedon ?? '').slice(0, 16),
          id: row.pluginassemblyid,
        }))
        if (!rows.length) return textOut(`环境 ${key}：没有匹配的插件程序集。`)
        return textOut(`环境 ${key}：${rows.length} 个插件程序集\n${table(rows, ['name', 'version', 'isolation', 'source', 'modified', 'id'])}`)
      }

      if (args.action === 'types') {
        const filters = []
        if (args.assembly) filters.push(`contains(assemblyname,'${esc(args.assembly)}')`)
        if (args.typename || args.name) filters.push(`contains(typename,'${esc(args.typename ?? args.name)}')`)
        if (args.workflowactivity !== undefined) filters.push(`isworkflowactivity eq ${args.workflowactivity}`)
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'plugintypes',
          query: {
            ...(filters.length ? { $filter: filters.join(' and ') } : {}),
            $select: 'plugintypeid,typename,friendlyname,assemblyname,isworkflowactivity,modifiedon',
            $orderby: 'typename asc',
            $top: top,
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = (response?.data?.value ?? []).map((row) => ({
          typename: firstLine(row.typename, 60),
          assembly: row.assemblyname,
          activity: row.isworkflowactivity ? '是' : '',
          modified: String(row.modifiedon ?? '').slice(0, 16),
          id: row.plugintypeid,
        }))
        if (!rows.length) return textOut(`环境 ${key}：没有匹配的插件类型。`)
        return textOut(`环境 ${key}：${rows.length} 个插件类型\n${table(rows, ['typename', 'assembly', 'activity', 'modified', 'id'])}`)
      }

      if (args.action === 'steps') {
        const filters = []
        if (args.name) filters.push(`contains(name,'${esc(args.name)}')`)
        if (args.typename || args.assembly) {
          const typeFilter = args.typename
            ? `contains(typename,'${esc(args.typename)}')`
            : `contains(assemblyname,'${esc(args.assembly)}')`
          const types = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'plugintypes',
            query: { $filter: typeFilter, $select: 'plugintypeid', $top: 200 },
            capability: 'data.read',
            signal,
            tool,
          })
          const ids = (types?.data?.value ?? []).map((row) => row.plugintypeid)
          if (!ids.length) return textOut(`环境 ${key}：没有匹配「${args.typename ?? args.assembly}」的插件类型。`)
          filters.push(`(${ids.map((id) => `_plugintypeid_value eq ${id}`).join(' or ')})`)
        }
        const messageIds = async (message) => {
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'sdkmessages',
            query: { $filter: `name eq '${esc(message)}'`, $select: 'sdkmessageid', $top: 10 },
            capability: 'data.read',
            signal,
            tool,
          })
          return (response?.data?.value ?? []).map((row) => row.sdkmessageid)
        }
        if (args.message) {
          const ids = await messageIds(args.message)
          if (!ids.length) return textOut(`环境 ${key}：没有名为「${args.message}」的消息。`)
          filters.push(`(${ids.map((id) => `_sdkmessageid_value eq ${id}`).join(' or ')})`)
        }
        if (args.entity) {
          let messageFilter = ''
          if (args.message) {
            const ids = await messageIds(args.message)
            if (ids.length) messageFilter = ` and (${ids.map((id) => `_sdkmessageid_value eq ${id}`).join(' or ')})`
          }
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'sdkmessagefilters',
            query: { $filter: `primaryobjecttypecode eq '${esc(args.entity)}'${messageFilter}`, $select: 'sdkmessagefilterid', $top: 50 },
            capability: 'data.read',
            signal,
            tool,
          })
          const ids = (response?.data?.value ?? []).map((row) => row.sdkmessagefilterid)
          if (!ids.length) return textOut(`环境 ${key}：没有针对 ${args.entity}${args.message ? ` / ${args.message}` : ''} 的消息过滤记录（这类步骤只挂在具体表上，不挂全表）。`)
          filters.push(`(${ids.map((id) => `_sdkmessagefilterid_value eq ${id}`).join(' or ')})`)
        }
        if (args.stage) {
          const code = { prevalidation: 10, preoperation: 20, postoperation: 40 }[args.stage]
          if (code === undefined) throw new DvError(`未知 stage：${args.stage}`, { code: 'bad-args' })
          filters.push(`stage eq ${code}`)
        }
        if (args.mode) {
          const code = { sync: 0, async: 1 }[args.mode]
          if (code === undefined) throw new DvError(`未知 mode：${args.mode}`, { code: 'bad-args' })
          filters.push(`mode eq ${code}`)
        }
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'sdkmessageprocessingsteps',
          query: {
            ...(filters.length ? { $filter: filters.join(' and ') } : {}),
            $select: 'sdkmessageprocessingstepid,name,stage,mode,rank,filteringattributes,statecode',
            $expand: 'sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename,assemblyname)',
            $orderby: 'modifiedon desc',
            $top: top,
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = (response?.data?.value ?? []).map((row) => ({
          name: firstLine(row.name, 40),
          message: row.sdkmessageid?.name ?? '',
          entity: row.sdkmessagefilterid?.primaryobjecttypecode ?? '',
          stage: STAGE[row.stage] ?? row.stage,
          mode: MODE[row.mode] ?? row.mode,
          rank: row.rank,
          filtering: firstLine(row.filteringattributes ?? '', 30) || '（全部）',
          id: row.sdkmessageprocessingstepid,
        }))
        if (!rows.length) return textOut(`环境 ${key}：没有匹配的步骤。`)
        return textOut(`环境 ${key}：${rows.length} 个步骤\n${table(rows, ['name', 'message', 'entity', 'stage', 'mode', 'rank', 'filtering', 'id'])}\n提示：空表=消息对所有表生效；filtering（全部）=任何列变化都触发。`)
      }

      if (args.action === 'step') {
        if (!args.id && !args.name) throw new DvError('step 需要 id 或 name。', { code: 'bad-args' })
        let row
        if (args.id) {
          if (!isGuid(args.id)) throw new DvError('id 不是 GUID。', { code: 'bad-args' })
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: `sdkmessageprocessingsteps(${args.id})`,
            query: { $expand: 'sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename,assemblyname)' },
            capability: 'data.read',
            signal,
            tool,
          })
          row = response?.data
        } else {
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'sdkmessageprocessingsteps',
            query: {
              $filter: `name eq '${esc(args.name)}'`,
              $select: 'sdkmessageprocessingstepid,name,stage,mode,rank,filteringattributes,statecode,configuration,supporteddeployment,invocationsource,asyncautodelete',
              $expand: 'sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename,assemblyname)',
              $top: 2,
            },
            capability: 'data.read',
            signal,
            tool,
          })
          const rows = response?.data?.value ?? []
          if (!rows.length) throw new DvError(`找不到步骤「${args.name}」。`, { code: 'step-not-found', hint: '步骤名通常是「类名: 消息 of 表」，先用 steps 搜片段。' })
          if (rows.length > 1) throw new DvError(`步骤名不唯一：「${args.name}」`, { code: 'ambiguous-step', hint: `用 id 指定：${rows.map((item) => item.sdkmessageprocessingstepid).join(' / ')}` })
          row = rows[0]
        }
        if (!row?.sdkmessageprocessingstepid) throw new DvError('读不到步骤。', { code: 'step-not-found' })

        const images = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'sdkmessageprocessingstepimages',
          query: {
            $filter: `_sdkmessageprocessingstepid_value eq ${row.sdkmessageprocessingstepid}`,
            $select: 'name,entityalias,imagetype,attributes,messagepropertyname',
            $top: 20,
          },
          capability: 'data.read',
          signal,
          tool,
        })

        const lines = [
          `环境 ${key}（${env.url}）`,
          kv({
            步骤: row.name,
            消息: row.sdkmessageid?.name,
            表: row.sdkmessagefilterid?.primaryobjecttypecode ?? '（所有表）',
            阶段: STAGE[row.stage] ?? row.stage,
            模式: MODE[row.mode] ?? row.mode,
            顺序: row.rank,
            过滤列: row.filteringattributes ? String(row.filteringattributes).split(',').join(', ') : '（全部列变化都触发）',
            插件类型: row.plugintypeid?.typename,
            程序集: row.plugintypeid?.assemblyname,
            部署: DEPLOY[row.supporteddeployment] ?? row.supporteddeployment,
            异步自动删除: row.asyncautodelete,
            id: row.sdkmessageprocessingstepid,
          }),
        ]
        if (row.configuration) lines.push('', `配置（unsecure）：\n${String(row.configuration).slice(0, 3000)}`)
        const imageRows = (images?.data?.value ?? []).map((image) => ({
          name: image.name,
          type: IMAGE[image.imagetype] ?? image.imagetype,
          alias: image.entityalias,
          property: image.messagepropertyname,
          attributes: firstLine(image.attributes, 60) || '（全部）',
        }))
        lines.push('', imageRows.length ? `映像：\n${table(imageRows, ['name', 'type', 'alias', 'property', 'attributes'])}` : '映像：无')
        lines.push('', '只读：步骤的修改（过滤列/映像/启用停用）请在插件注册工具里做。')
        return textOut(lines.join('\n'))
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}
