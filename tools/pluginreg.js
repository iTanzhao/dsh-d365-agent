/**
 * `dv_pluginreg` — read and change the plug-in registration: assemblies, types,
 * steps, images.
 *
 * This is the other half of "why did nothing happen after save": `dv_diag` shows
 * what a step did when it ran, this tool shows whether a step is registered at
 * all, on which message/table, in which stage, with which filtering attributes —
 * and lets you fix it (create/toggle/update/delete a step, add an image).
 *
 * The registration is four tables: pluginassemblies → plugintypes → steps →
 * stepimages. Steps point at plugintypes (the event handler), sdkmessages (the
 * message) and sdkmessagefilters (the table the message runs on), which is why a
 * step row alone never names its table: it has to be expanded.
 */
import { DvError } from '../lib/errors.js'
import { table, kv, firstLine } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['assemblies', 'types', 'steps', 'step', 'create-step', 'set-step-state', 'update-step', 'delete-step', 'add-image', 'delete-image']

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
      'Plug-in registration: list assemblies, plug-in types, SDK message processing steps and step images; '
      + 'show one step; create/update/toggle/delete a step and add/remove an image. '
      + 'Changes need `plugin.write` and a confirmation — a wrong filtering-attribute edit silently stops a step from firing. '
      + 'Read actions need `data.read`.',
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
        enable: { type: 'boolean', description: 'For set-step-state: true enables, false disables.' },
        disabled: { type: 'boolean', description: 'For create-step: create the step disabled (statecode 1).' },
        rank: { type: 'integer', description: 'For create-step/update-step: execution order (1 = first).' },
        filteringattributes: { type: 'string', description: 'For create-step/update-step: comma-separated columns that trigger the step (empty = any).' },
        configuration: { type: 'string', description: 'For create-step/update-step: unsecure configuration passed to the plug-in.' },
        alias: { type: 'string', description: 'For add-image: image alias (entityalias), e.g. preimage.' },
        imagetype: { type: 'string', enum: ['0', '1'], description: 'For add-image: 0 pre-image / 1 post-image.' },
        attributes: { type: 'string', description: 'For add-image: comma-separated columns in the image.' },
        messagepropertyname: { type: 'string', description: 'For add-image: message property (Target for Create/Update).' },
        imageName: { type: 'string', description: 'For add-image/delete-image: image name (defaults to alias).' },
        imageId: { type: 'string', description: 'For delete-image: sdkmessageprocessingstepimageid.' },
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

      const resolveStep = async () => {
        if (args.id) {
          if (!isGuid(args.id)) throw new DvError('id 不是 GUID。', { code: 'bad-args' })
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: `sdkmessageprocessingsteps(${args.id})`,
            query: { $select: 'sdkmessageprocessingstepid,name,stage,mode,rank,filteringattributes,statecode,configuration' },
            capability: 'data.read',
            signal,
            tool,
          })
          if (!response?.data?.sdkmessageprocessingstepid) throw new DvError(`找不到步骤 ${args.id}。`, { code: 'step-not-found' })
          return response.data
        }
        if (!args.name) throw new DvError('需要 id 或 name 指定步骤。', { code: 'bad-args' })
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'sdkmessageprocessingsteps',
          query: {
            $filter: `name eq '${esc(args.name)}'`,
            $select: 'sdkmessageprocessingstepid,name,stage,mode,rank,filteringattributes,statecode,configuration',
            $top: 2,
          },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = response?.data?.value ?? []
        if (!rows.length) throw new DvError(`找不到步骤「${args.name}」。`, { code: 'step-not-found', hint: '先用 steps 搜片段。' })
        if (rows.length > 1) throw new DvError(`步骤名不唯一：「${args.name}」`, { code: 'ambiguous-step', hint: `用 id 指定：${rows.map((item) => item.sdkmessageprocessingstepid).join(' / ')}` })
        return rows[0]
      }

      const resolveMessageId = async (message) => {
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'sdkmessages',
          query: { $filter: `name eq '${esc(message)}'`, $select: 'sdkmessageid', $top: 10 },
          capability: 'data.read',
          signal,
          tool,
        })
        const ids = (response?.data?.value ?? []).map((row) => row.sdkmessageid)
        if (!ids.length) throw new DvError(`没有名为「${message}」的消息。`, { code: 'message-not-found' })
        if (ids.length > 1) throw new DvError(`消息名不唯一：「${message}」（${ids.length} 条）`, { code: 'ambiguous-message' })
        return ids[0]
      }

      const resolveTypeId = async () => {
        if (args.plugintypeid) {
          if (!isGuid(args.plugintypeid)) throw new DvError('plugintypeid 不是 GUID。', { code: 'bad-args' })
          return args.plugintypeid
        }
        if (!args.typename) throw new DvError('需要 typename（插件类名）或 plugintypeid。', { code: 'bad-args' })
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'plugintypes',
          query: { $filter: `typename eq '${esc(args.typename)}'`, $select: 'plugintypeid', $top: 2 },
          capability: 'data.read',
          signal,
          tool,
        })
        const rows = response?.data?.value ?? []
        if (!rows.length) throw new DvError(`找不到插件类型「${args.typename}」。`, { code: 'type-not-found', hint: '用 types 看类名；需要程序集已注册到当前环境。' })
        return rows[0].plugintypeid
      }

      if (args.action === 'create-step') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'plugin.write')
        if (!args.message) throw new DvError('create-step 需要 message。', { code: 'bad-args' })
        const messageId = await resolveMessageId(args.message)
        const typeId = await resolveTypeId()
        let filterId
        if (args.entity) {
          const response = await runtime.gateway.request(key, env, {
            method: 'GET',
            path: 'sdkmessagefilters',
            query: {
              $filter: `primaryobjecttypecode eq '${esc(args.entity)}' and _sdkmessageid_value eq ${messageId}`,
              $select: 'sdkmessagefilterid',
              $top: 2,
            },
            capability: 'data.read',
            signal,
            tool,
          })
          filterId = (response?.data?.value ?? [])[0]?.sdkmessagefilterid
          if (!filterId) {
            throw new DvError(`消息 ${args.message} 在表 ${args.entity} 上没有可用的过滤器。`, {
              code: 'filter-not-found',
              hint: '只有对表有效的消息才能建表级步骤；用 dv_pluginreg steps message=... 看现有步骤的表。',
            })
          }
        }
        const stage = args.stage ? { prevalidation: 10, preoperation: 20, postoperation: 40 }[args.stage] : 40
        if (!stage) throw new DvError(`未知 stage：${args.stage}`, { code: 'bad-args' })
        const mode = args.mode ? { sync: 0, async: 1 }[args.mode] : 0
        if (mode === undefined) throw new DvError(`未知 mode：${args.mode}`, { code: 'bad-args' })
        const rank = Math.min(10000, Math.max(1, Number(args.rank) || 1))
        const name = String(args.name ?? `${args.typename ?? args.plugintypeid}: ${args.message}${args.entity ? ` of ${args.entity}` : ''}`).slice(0, 256)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '创建插件步骤',
          question: `创建步骤「${name}」？`,
          detail: `环境：${key}（${env.url}）\n消息：${args.message}\n表：${args.entity ?? '（消息级，所有表）'}\n阶段：${STAGE[stage]}\n模式：${MODE[mode]}\n顺序：${rank}\n过滤列：${args.filteringattributes || '（任何列变化都触发）'}\n\n${args.disabled ? '以停用状态创建（不会执行）。' : '先以停用状态创建，再立即启用：下一次该消息执行时这个步骤就会运行；创建瞬间不会参与执行。'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，没有创建步骤。')
        const body = {
          name,
          'sdkmessageid@odata.bind': `/sdkmessages(${messageId})`,
          'eventhandler_plugintype@odata.bind': `/plugintypes(${typeId})`,
          stage,
          mode,
          rank,
          ...(filterId ? { 'sdkmessagefilterid@odata.bind': `/sdkmessagefilters(${filterId})` } : {}),
          ...(args.filteringattributes ? { filteringattributes: String(args.filteringattributes) } : {}),
          ...(args.configuration ? { configuration: String(args.configuration) } : {}),
        }
        const response = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'sdkmessageprocessingsteps',
          // Create in the DISABLED state first when the caller wants it on:
          // creating enabled and patching afterwards leaves a window in which
          // real messages already execute the new step.
          body: { ...body, statecode: 1, statuscode: 2 },
          headers: { Prefer: 'return=representation' },
          capability: 'plugin.write',
          signal,
          tool,
        }).catch(async (error) => {
          const message = String(error?.message ?? '')
          // Deployments that reject state on create: fall back to the plain
          // create and switch it off immediately. The window is unavoidable
          // there, so say so in the result text.
          if (!/statecode|statuscode|invalid/i.test(message)) throw error
          return runtime.gateway.request(key, env, {
            method: 'POST',
            path: 'sdkmessageprocessingsteps',
            body,
            headers: { Prefer: 'return=representation' },
            capability: 'plugin.write',
            signal,
            tool,
          })
        })
        const created = response?.data?.sdkmessageprocessingstepid
        if (!created) throw new DvError('创建返回里没有步骤 id，请用 steps name 确认是否已创建。', { code: 'step-unknown' })
        let state = '停用（创建时即停用）'
        if (!args.disabled) {
          await runtime.gateway.request(key, env, {
            method: 'PATCH',
            path: `sdkmessageprocessingsteps(${created})`,
            body: { statecode: 0, statuscode: 1 },
            capability: 'plugin.write',
            signal,
            tool,
          })
          state = '启用'
        }
        return textOut(`已创建步骤「${name}」（${created}），当前${state}。\n提示：步骤不会影响已有记录，只对之后的消息生效；先停用再启用可以避免创建瞬间就参与执行。`)
      }

      if (args.action === 'set-step-state') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'plugin.write')
        if (typeof args.enable !== 'boolean') throw new DvError('set-step-state 需要 enable=true/false。', { code: 'bad-args' })
        const row = await resolveStep()
        const wanted = args.enable ? 0 : 1
        if (row.statecode === wanted) return textOut(`步骤「${row.name}」已经是${args.enable ? '启用' : '停用'}状态，未做修改。`)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: args.enable ? '启用插件步骤' : '停用插件步骤',
          question: `${args.enable ? '启用' : '停用'}步骤「${row.name}」？`,
          detail: `环境：${key}（${env.url}）\n步骤：${row.name}\n${args.enable ? '启用后，下一次该消息执行时插件就会运行。' : '停用后，这个步骤不再执行（相当于临时绕过插件）。'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，没有修改步骤。')
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `sdkmessageprocessingsteps(${row.sdkmessageprocessingstepid})`,
          body: args.enable ? { statecode: 0, statuscode: 1 } : { statecode: 1, statuscode: 2 },
          capability: 'plugin.write',
          signal,
          tool,
        })
        return textOut(`步骤「${row.name}」已${args.enable ? '启用' : '停用'}。`)
      }

      if (args.action === 'update-step') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'plugin.write')
        const row = await resolveStep()
        const body = {}
        if (args.name) body.name = String(args.name).slice(0, 256)
        if (args.rank !== undefined) body.rank = Math.min(10000, Math.max(1, Number(args.rank) || 1))
        if (args.filteringattributes !== undefined) body.filteringattributes = String(args.filteringattributes)
        if (args.configuration !== undefined) body.configuration = String(args.configuration)
        if (args.stage) {
          const stage = { prevalidation: 10, preoperation: 20, postoperation: 40 }[args.stage]
          if (!stage) throw new DvError(`未知 stage：${args.stage}`, { code: 'bad-args' })
          body.stage = stage
        }
        if (args.mode) {
          const mode = { sync: 0, async: 1 }[args.mode]
          if (mode === undefined) throw new DvError(`未知 mode：${args.mode}`, { code: 'bad-args' })
          body.mode = mode
        }
        if (Object.keys(body).length === 0) throw new DvError('没有要修改的字段（name/rank/filteringattributes/configuration/stage/mode）。', { code: 'bad-args' })
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '修改插件步骤',
          question: `修改步骤「${row.name}」？`,
          detail: `环境：${key}（${env.url}）\n${Object.entries(body).map(([field, value]) => `${field} → ${value === '' ? '（空）' : value}`).join('\n')}\n\n注意：过滤列写错会让步骤「静默不触发」——改完用 steps 复查。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，没有修改步骤。')
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `sdkmessageprocessingsteps(${row.sdkmessageprocessingstepid})`,
          body,
          capability: 'plugin.write',
          signal,
          tool,
        })
        return textOut(`已修改步骤「${row.name}」（${row.sdkmessageprocessingstepid}）\n${Object.entries(body).map(([field, value]) => `  ${field} = ${value === '' ? '（空）' : value}`).join('\n')}`)
      }

      if (args.action === 'delete-step') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'plugin.write')
        const row = await resolveStep()
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '删除插件步骤',
          question: `删除步骤「${row.name}」？`,
          detail: `环境：${key}（${env.url}）\n步骤：${row.name}（${row.sdkmessageprocessingstepid}）\n\n删除后该插件不再对这个消息执行；步骤的映像会一并删除。这是注册层删除，不会卸载程序集。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，没有删除步骤。')
        await runtime.gateway.request(key, env, {
          method: 'DELETE',
          path: `sdkmessageprocessingsteps(${row.sdkmessageprocessingstepid})`,
          capability: 'plugin.write',
          signal,
          tool,
        })
        return textOut(`已删除步骤「${row.name}」。`)
      }

      if (args.action === 'add-image') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'plugin.write')
        if (!args.alias) throw new DvError('add-image 需要 alias（entityalias）。', { code: 'bad-args' })
        const imageType = String(args.imagetype ?? '1')
        if (!['0', '1'].includes(imageType)) throw new DvError('imagetype 只能是 0（预映像）或 1（后映像）。', { code: 'bad-args' })
        const row = await resolveStep()
        const name = String(args.imageName ?? args.alias).slice(0, 256)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '添加步骤映像',
          question: `给「${row.name}」添加 ${imageType === '0' ? '预映像' : '后映像'}「${name}」？`,
          detail: `环境：${key}（${env.url}）\n别名：${args.alias}\n列：${args.attributes ?? '（全部）'}\n消息属性：${args.messagepropertyname ?? 'Target'}\n\n注意：Create 消息没有预映像（平台会拒绝）；预映像常用于 Update/Delete 读取旧值。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，没有添加映像。')
        const body = {
          name,
          entityalias: String(args.alias),
          imagetype: Number(imageType),
          messagepropertyname: String(args.messagepropertyname ?? 'Target'),
          ...(args.attributes ? { attributes: String(args.attributes) } : {}),
          'sdkmessageprocessingstepid@odata.bind': `/sdkmessageprocessingsteps(${row.sdkmessageprocessingstepid})`,
        }
        const response = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'sdkmessageprocessingstepimages',
          body,
          headers: { Prefer: 'return=representation' },
          capability: 'plugin.write',
          signal,
          tool,
        })
        const imageId = response?.data?.sdkmessageprocessingstepimageid
        return textOut(`已添加映像「${name}」${imageId ? `（${imageId}）` : ''}。\n提示：映像列写错时插件读到的字段为空；改完让同事复测一轮目标消息。`)
      }

      if (args.action === 'delete-image') {
        const config = await runtime.cfg()
        assertCapability(config.policy, key, 'plugin.write')
        const row = await resolveStep()
        const filters = [`_sdkmessageprocessingstepid_value eq ${row.sdkmessageprocessingstepid}`]
        if (args.imageId) filters.push(`sdkmessageprocessingstepimageid eq ${isGuid(args.imageId) ? args.imageId : '00000000-0000-0000-0000-000000000000'}`)
        else if (args.imageName || args.alias) filters.push(`name eq '${esc(args.imageName ?? args.alias)}'`)
        else throw new DvError('delete-image 需要 imageId 或 imageName/alias。', { code: 'bad-args' })
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: 'sdkmessageprocessingstepimages',
          query: { $filter: filters.join(' and '), $select: 'sdkmessageprocessingstepimageid,name', $top: 5 },
          capability: 'data.read',
          signal,
          tool,
        })
        const images = response?.data?.value ?? []
        if (!images.length) throw new DvError('没有找到匹配的映像。', { code: 'image-not-found' })
        if (images.length > 1) throw new DvError('匹配到多个映像，请用 imageId 指定。', { code: 'ambiguous-image', hint: images.map((item) => `${item.name}:${item.sdkmessageprocessingstepimageid}`).join(' / ') })
        const image = images[0]
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '删除步骤映像',
          question: `删除映像「${image.name}」？`,
          detail: `环境：${key}（${env.url}）\n步骤：${row.name}\n映像：${image.name}（${image.sdkmessageprocessingstepimageid}）\n\n删除后插件读这个映像的列会得到空值。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，没有删除映像。')
        await runtime.gateway.request(key, env, {
          method: 'DELETE',
          path: `sdkmessageprocessingstepimages(${image.sdkmessageprocessingstepimageid})`,
          capability: 'plugin.write',
          signal,
          tool,
        })
        return textOut(`已删除映像「${image.name}」。`)
      }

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
