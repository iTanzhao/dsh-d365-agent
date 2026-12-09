/**
 * `dv_solution` — the delivery unit: what gets shipped, and when.
 *
 * Publishing is the highest-leverage write: one PublishAllXml can push every
 * pending customization into every user's session. Removing components is
 * additive-only here (nothing is removed), matching architecture.md.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DvError } from '../lib/errors.js'
import { assertEntityName, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { cancelPlan, claimPlan, createPlan, finishPlan, listPlans, loadPlan } from '../lib/plans.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'show', 'components', 'publishers', 'create', 'create-publisher', 'update', 'create-patch', 'promote', 'plan-add-components', 'publish', 'export', 'import', 'execute', 'cancel']

const escape = (value) => String(value).replace(/'/g, "''")

/**
 * `solutioncomponent.componenttype` numbers, as they appear in delivery
 * solutions. Numbers outside this table are printed as `类型 <n>` instead of
 * being dressed up as a guess.
 */
const COMPONENT_TYPES = {
  1: '表',
  2: '列',
  3: '关系',
  4: '属性映射',
  5: '显示字符串',
  6: '显示字符串映射',
  7: '窗体',
  8: '视图',
  9: '工作流',
  10: 'ISV 配置',
  11: '实体关系',
  12: '本地化标签',
  13: '特权',
  15: '自定义控件',
  16: '控件默认配置',
  17: '实体键',
  18: '应用',
  19: '插件程序集',
  20: '插件步骤',
  21: '服务终结点',
  22: '安全角色',
  23: '角色特权',
  24: '路由规则',
  25: '路由规则项',
  26: '图表',
  27: 'SDK 消息',
  28: 'SDK 消息响应',
  30: 'SDK 消息对',
  60: '系统表单',
  61: 'Web 资源',
  62: '站点地图',
  63: '报表图表',
  65: '报表',
  70: '字段安全配置',
  71: '字段安全权限',
  80: '模型驱动应用',
  90: '插件类型',
  91: '插件程序集',
  92: '插件步骤',
  93: '插件步骤映像',
  95: '服务终结点',
  300: '其他',
}

/**
 * How to turn a component's object id into a readable name, per component type.
 * Types addressed by one entity set are listed here; a column (type 2) has no
 * such set and is resolved through its parent table instead (see `components`).
 */
const COMPONENT_LOOKUP = {
  1: { set: (id) => `EntityDefinitions(${id})`, name: 'LogicalName' },
  8: { set: (id) => `savedqueries(${id})`, name: 'name' },
  9: { set: (id) => `workflows(${id})`, name: 'name' },
  18: { set: (id) => `appmodules(${id})`, name: 'uniquename' },
  19: { set: (id) => `pluginassemblies(${id})`, name: 'name' },
  20: { set: (id) => `roles(${id})`, name: 'name' },
  21: { set: (id) => `serviceendpoints(${id})`, name: 'name' },
  26: { set: (id) => `savedqueryvisualizations(${id})`, name: 'name' },
  60: { set: (id) => `systemforms(${id})`, name: 'name' },
  61: { set: (id) => `webresourceset(${id})`, name: 'name' },
  62: { set: (id) => `sitemaps(${id})`, name: 'sitemapname' },
  65: { set: (id) => `reports(${id})`, name: 'name' },
  70: { set: (id) => `fieldsecurityprofiles(${id})`, name: 'name' },
  80: { set: (id) => `appmodules(${id})`, name: 'uniquename' },
  90: { set: (id) => `plugintypes(${id})`, name: 'typename' },
  91: { set: (id) => `pluginassemblies(${id})`, name: 'name' },
  92: { set: (id) => `sdkmessageprocessingsteps(${id})`, name: 'name' },
  95: { set: (id) => `serviceendpoints(${id})`, name: 'name' },
}

/** How many components `resolve` will name in one call (one request each). */
const RESOLVE_CAP = 60

function describeComponents(plan) {
  return plan.payload.components.map((item, index) => `${index + 1}. type ${item.type} / ${item.id}`).join('\n')
}

/** One solution row by unique name (or by GUID), or undefined. */
async function loadSolutionRow(runtime, key, env, name, signal) {
  const target = String(name ?? '').trim()
  const filter = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target)
    ? `solutionid eq ${target}`
    : `uniquename eq '${escape(target)}'`
  const response = await runtime.gateway.getAll(key, env, 'solutions', {
    query: {
      $filter: filter,
      $select: 'solutionid,uniquename,friendlyname,version,ismanaged,parentsolutionid',
      $top: '2',
    },
    maxRecords: 2,
    capability: 'metadata.read',
    signal,
    tool: 'dv_solution',
  })
  return response.value[0]
}

/** Next patch version: the fourth part is the patch counter (1.0.0.0 → 1.0.0.1). */
function bumpPatchVersion(version) {
  const parts = String(version ?? '1.0.0.0').split('.').map((item) => Number(item) || 0)
  while (parts.length < 4) parts.push(0)
  parts[3] += 1
  return parts.slice(0, 4).join('.')
}

function compareVersion(left, right) {
  const a = String(left ?? '0.0.0.0').split('.').map((item) => Number(item) || 0)
  const b = String(right ?? '0.0.0.0').split('.').map((item) => Number(item) || 0)
  for (let index = 0; index < 4; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_solution',
    description:
      'Work with solutions: list/show, components, publishers, create/update, create a publisher, add components, '
      + 'create/promote patches, publish (PublishAllXml or scoped PublishXml), export/import. Writes need `solution.write`. '
      + 'Removing components is not supported (deliberate: it cannot be undone in the target environment). Published '
      + 'changes reach end users immediately — confirm the scope. Imports return the ImportJobId when the service '
      + 'provides it — follow it with `dv_job`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        solution: { type: 'string', description: 'Solution unique name.' },
        publisher: { type: 'string', description: 'Publisher unique name (required for create; for create-publisher: the new publisher unique name).' },
        customizationPrefix: { type: 'string', description: 'For create-publisher: 2–8 lowercase alphanumeric prefix (defaults to the unique name).' },
        optionValuePrefix: { type: 'integer', description: 'For create-publisher: starting option-set value prefix (default random 10000–89999).' },
        parent: { type: 'string', description: 'For create-patch: the base solution unique name.' },
        description: { type: 'string', description: 'Description text (create-publisher).' },
        friendlyName: { type: 'string', description: 'Display name for create/update.' },
        version: { type: 'string', description: 'Four-part version, e.g. 1.0.0.0.' },
        components: {
          type: 'array',
          description: 'For plan-add-components: [{type: 1 (table) | 2 (column) | 56 (form) | 61 (web resource), id: GUID}]',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['type', 'id'],
            properties: {
              type: { type: 'integer', description: 'Numeric component type.' },
              id: { type: 'string', description: 'Component GUID in the source environment.' },
            },
          },
        },
        publishAll: { type: 'boolean', description: 'For publish: publish everything (default false → scoped to entities).' },
        entities: { type: 'array', description: 'For publish: entity logical names to publish (empty = none).', items: { type: 'string' } },
        file: { type: 'string', description: 'For export: target .zip path; for import: source .zip path.' },
        managed: { type: 'boolean', description: 'For export: export a managed package (default false → unmanaged).' },
        importJobId: { type: 'string', description: 'For import: optional GUID for the import job.' },
        overwrite: { type: 'boolean', description: 'For import: overwrite unmanaged customizations (default false).' },
        planId: { type: 'string', description: 'Plan id for execute/cancel.' },
        filter: { type: 'string', description: 'For list: OData $filter without the prefix, e.g. "ismanaged eq true" or "contains(uniquename,\'ROWPO\')".' },
        componentType: { type: 'integer', description: 'For components: keep only this numeric component type (1 table, 2 column, 26 view, 60 form, 61 web resource…).' },
        resolve: { type: 'boolean', description: 'For components: also name each component (tables, views, forms, web resources, workflows, plug-ins, roles, apps). One request per named row, capped at 60.' },
        top: { type: 'integer', description: 'For list/components: rows to return (default 200 / 500, max 1000).' },
        page: { type: 'string', description: 'For list/components: continue from a previous 「下一页」 link (fetch it as-is).' },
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

      if (args.action === 'list') {
        const limit = Math.min(Math.max(Number(args.top ?? 200), 1), 1000)
        const page = args.page
          ? await runtime.gateway.getPage(key, env, args.page, { maxRecords: limit, capability: 'metadata.read', signal, tool: 'dv_solution' })
          : await runtime.gateway.getAll(key, env, 'solutions', {
            query: {
              $select: 'uniquename,friendlyname,version,ismanaged,installedon',
              ...(args.filter ? { $filter: args.filter } : {}),
              $orderby: 'uniquename',
              $top: String(limit),
            },
            maxRecords: limit,
            capability: 'metadata.read',
            signal,
            tool: 'dv_solution',
          })
        return textOut(`${page.value.length} 个解决方案${page.truncated ? `（已到 ${limit} 条上限）` : ''}\n${table(page.value, [
          { key: 'uniquename', label: 'unique' },
          { key: 'friendlyname', label: 'name' },
          { key: 'version', label: 'version' },
          { key: 'ismanaged', label: 'managed' },
        ])}${page.nextLink ? `\n\n下一页（用 page 参数原样传回）：\n${page.nextLink}` : ''}`)
      }

      if (args.action === 'show') {
        const solution = String(args.solution ?? '').trim()
        if (!solution) throw new DvError('需要 solution。', { code: 'bad-args' })
        const select = 'solutionid,uniquename,friendlyname,version,ismanaged,installedon,description,modifiedon'
        const lookup = async (expand) => runtime.gateway.getAll(key, env, 'solutions', {
          query: {
            $filter: `uniquename eq '${escape(solution)}'`,
            $select: select,
            ...(expand ? { $expand: 'publisherid($select=uniquename,friendlyname,customizationprefix)' } : {}),
            $top: '2',
          },
          maxRecords: 2,
          capability: 'metadata.read',
          signal,
          tool: 'dv_solution',
        })
        let rows
        try {
          rows = await lookup(true)
        } catch {
          // Some orgs reject $expand on solutions; the publisher is a nicety, not the answer.
          rows = await lookup(false)
        }
        const row = rows.value[0]
        if (!row) throw new DvError(`没找到解决方案：${solution}`, { code: 'not-found', hint: '先用 dv_solution list 看唯一名。' })
        const detail = { ...row }
        delete detail['@odata.etag']
        return textOut(json(detail))
      }

      if (args.action === 'components') {
        // Removal via the Web API is not reliable (RemoveSolutionComponent rejects
        // valid payloads and AddSolutionComponent reports "does not exist"), so
        // this action is deliberately read-only: list what the solution carries.
        const solution = String(args.solution ?? '').trim()
        if (!solution) throw new DvError('需要 solution（唯一名）。', { code: 'bad-args' })
        const found = await runtime.gateway.request(key, env, {
          path: 'solutions',
          query: { $filter: `uniquename eq '${escape(solution)}'`, $select: 'solutionid,uniquename,version', $top: '2' },
          capability: 'metadata.read',
          signal,
          tool: 'dv_solution',
        })
        const row = found.data?.value?.[0]
        if (!row) throw new DvError(`没找到解决方案：${solution}`, { code: 'not-found', hint: '先用 dv_solution list 看唯一名。' })
        const limit = Math.min(Math.max(Number(args.top ?? 500), 1), 1000)
        const filterParts = [`_solutionid_value eq ${row.solutionid}`]
        if (Number.isInteger(args.componentType)) filterParts.push(`componenttype eq ${args.componentType}`)
        const page = args.page
          ? await runtime.gateway.getPage(key, env, args.page, { maxRecords: limit, capability: 'metadata.read', signal, tool: 'dv_solution' })
          : await runtime.gateway.getAll(key, env, 'solutioncomponents', {
            query: {
              $filter: filterParts.join(' and '),
              $select: 'solutioncomponentid,componenttype,objectid,rootsolutioncomponentid',
              $top: String(limit),
            },
            maxRecords: limit,
            capability: 'metadata.read',
            signal,
            tool: 'dv_solution',
          })
        const raw = page.value
        // `resolve` trades a handful of reads for readable names. Chunked so 60
        // rows do not serialize into 60 round trips.
        const names = new Map()
        if (args.resolve) {
          // A column (type 2) has no standalone entity set, but its parent table
          // is reachable: `rootsolutioncomponentid` is the solutioncomponent id
          // of the table that carries it, and that row's objectid is the table
          // id. Without this, a column shows only a GUID and the answer to
          // "which column" is invisible.
          const roots = new Map(
            raw.filter((c) => c.componenttype === 1).map((c) => [c.solutioncomponentid, c.objectid]),
          )
          const jobs = []
          for (const c of raw) {
            const spec = COMPONENT_LOOKUP[c.componenttype]
            if (spec) {
              jobs.push({ row: c, path: spec.set(c.objectid), name: spec.name })
              continue
            }
            const parent = c.componenttype === 2 ? roots.get(c.rootsolutioncomponentid) : undefined
            if (parent) {
              jobs.push({ row: c, path: `EntityDefinitions(${parent})/Attributes(${c.objectid})`, name: 'LogicalName' })
            }
          }
          const slice = jobs.slice(0, RESOLVE_CAP)
          for (let start = 0; start < slice.length; start += 8) {
            await Promise.all(slice.slice(start, start + 8).map(async (job) => {
              try {
                const response = await runtime.gateway.request(key, env, {
                  path: job.path,
                  query: { $select: job.name },
                  capability: 'metadata.read',
                  signal,
                  tool: 'dv_solution',
                })
                const value = response?.data?.[job.name]
                if (value) names.set(job.row.objectid, String(value))
              } catch {
                // A deleted or inaccessible component keeps its GUID: the row is
                // still evidence that the solution carries it.
              }
            }))
          }
        }
        const unresolved = args.resolve ? raw.filter((c) => !names.has(c.objectid)).length : 0
        const columns = [{ key: 'type', label: '类型' }, { key: 'id', label: '组件' }]
        if (args.resolve) columns.push({ key: 'name', label: '名称' })
        columns.push({ key: 'root', label: 'root' })
        return textOut(`${solution}（${row.version ?? ''}）：${raw.length} 个组件${page.truncated ? `（已到 ${limit} 条上限）` : ''}${unresolved ? `，${unresolved} 个未解析` : ''}\n${table(
          raw.map((c) => ({
            type: COMPONENT_TYPES[c.componenttype] ?? `类型 ${c.componenttype}`,
            id: c.objectid,
            name: names.get(c.objectid) ?? '',
            root: c.rootsolutioncomponentid ?? '',
          })),
          columns,
        )}${page.nextLink ? `\n\n下一页（用 page 参数原样传回）：\n${page.nextLink}` : ''}`)
      }

      if (args.action === 'publishers') {
        const limit = Math.min(Math.max(Number(args.top ?? 100), 1), 500)
        const page = await runtime.gateway.getAll(key, env, 'publishers', {
          query: {
            $select: 'uniquename,friendlyname,customizationprefix,customizationoptionvalueprefix,publisherid',
            ...(args.filter ? { $filter: args.filter } : {}),
            $orderby: 'uniquename',
            $top: String(limit),
          },
          maxRecords: limit,
          capability: 'metadata.read',
          signal,
          tool: 'dv_solution',
        })
        return textOut(`${page.value.length} 个发布者${page.truncated ? `（已到 ${limit} 条上限）` : ''}\n${table(page.value, [
          { key: 'uniquename', label: 'unique' },
          { key: 'friendlyname', label: 'name' },
          { key: 'customizationprefix', label: 'prefix' },
          { key: 'customizationoptionvalueprefix', label: 'opts' },
        ])}`)
      }

      if (args.action === 'create-publisher') {
        assertCapability(config.policy, key, 'solution.write')
        const name = String(args.publisher ?? '').trim().toLowerCase()
        if (!/^[a-z][a-z0-9]{1,7}$/.test(name)) {
          throw new DvError(`发布者唯一名不合法：${name || '(空)'}`, {
            code: 'bad-args',
            hint: '小写字母开头，2–8 位小写字母或数字，例如 contoso。',
          })
        }
        const prefix = String(args.customizationPrefix ?? name).trim().toLowerCase()
        if (!/^[a-z][a-z0-9]{1,7}$/.test(prefix)) {
          throw new DvError(`自定义前缀不合法：${prefix}`, { code: 'bad-args', hint: '小写字母开头，2–8 位小写字母或数字。' })
        }
        const optionPrefix = Number.isInteger(args.optionValuePrefix)
          ? args.optionValuePrefix
          : 10000 + Math.floor(Math.random() * 80000)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '新建发布者',
          question: `在 ${key} 创建发布者 ${name}（前缀 ${prefix}）？`,
          detail: `环境：${key}（${env.url}）\n唯一名：${name}\n自定义前缀：${prefix}\n选项值起始：${optionPrefix}\n\n发布者一旦被解决方案使用就不能删除或改前缀。`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'publishers',
          body: {
            uniquename: name,
            friendlyname: args.friendlyName ?? name,
            customizationprefix: prefix,
            customizationoptionvalueprefix: optionPrefix,
            ...(args.description ? { description: args.description } : {}),
          },
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        return textOut(`已创建发布者 ${name}（前缀 ${prefix}，选项值起始 ${optionPrefix}）。`)
      }

      if (args.action === 'create-patch') {
        assertCapability(config.policy, key, 'solution.write')
        const patch = String(args.solution ?? '').trim()
        const parentName = String(args.parent ?? '').trim()
        if (!patch) throw new DvError('需要 solution（补丁的唯一名）。', { code: 'bad-args' })
        if (!parentName) throw new DvError('需要 parent（父解决方案唯一名）。', { code: 'bad-args' })
        if (patch.toLowerCase() === parentName.toLowerCase()) {
          throw new DvError('补丁唯一名不能与父解决方案相同。', { code: 'bad-args' })
        }
        const parent = await loadSolutionRow(runtime, key, env, parentName, signal)
        if (!parent) throw new DvError(`找不到父解决方案：${parentName}`, { code: 'not-found', hint: '先用 dv_solution list 确认唯一名。' })
        if (parent.parentsolutionid) throw new DvError(`${parentName} 本身是补丁，不能再补丁化。`, { code: 'bad-args', hint: '补丁只能基于主解决方案创建。' })
        const existing = await loadSolutionRow(runtime, key, env, patch, signal)
        if (existing) throw new DvError(`解决方案 ${patch} 已存在。`, { code: 'conflict', hint: '换个补丁名，或先 promote/删除。' })
        const version = String(args.version ?? bumpPatchVersion(parent.version))
        if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) throw new DvError(`版本号不合法：${version}`, { code: 'bad-args', hint: '四段数字，如 1.0.0.1。' })
        if (compareVersion(version, parent.version) <= 0) {
          throw new DvError(`补丁版本必须大于父解决方案版本（${parent.version}）。`, { code: 'bad-args', hint: `建议 ${bumpPatchVersion(parent.version)}。` })
        }
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '创建补丁',
          question: `基于 ${parentName} 创建补丁 ${patch}（版本 ${version}）？`,
          detail: `环境：${key}（${env.url}）\n父解决方案：${parentName}（${parent.version}）\n补丁：${patch}（${version}）\n\n之后加入的组件会落在补丁层；发布时导出补丁，导入目标环境后再 promote 合并。`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'CloneAsPatch',
          body: {
            ParentSolutionUniqueName: parent.uniquename,
            SolutionUniqueName: patch,
            DisplayName: args.friendlyName ?? patch,
            VersionNumber: version,
          },
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        return textOut(`已创建补丁 ${patch}（${version}，父：${parentName}）。\n提示：把组件加入该补丁后导出即可；导入目标环境后，对具备相同父解决方案的环境用 action=promote 合并。`)
      }

      if (args.action === 'promote') {
        assertCapability(config.policy, key, 'solution.write')
        const patch = String(args.solution ?? '').trim()
        if (!patch) throw new DvError('需要 solution（补丁唯一名）。', { code: 'bad-args' })
        const row = await loadSolutionRow(runtime, key, env, patch, signal)
        if (!row) throw new DvError(`找不到解决方案：${patch}`, { code: 'not-found', hint: '先用 dv_solution list 确认唯一名。' })
        if (!row.parentsolutionid) {
          throw new DvError(`${patch} 不是补丁（没有父解决方案），不能 promote。`, { code: 'bad-args', hint: '只有补丁可以合并；主解决方案请直接发布/导出。' })
        }
        const parent = await loadSolutionRow(runtime, key, env, String(row.parentsolutionid), signal)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '合并补丁',
          question: `把补丁 ${patch} 合并进 ${parent?.uniquename ?? row.parentsolutionid}？`,
          detail: `环境：${key}（${env.url}）\n补丁：${patch}（${row.version}）\n父解决方案：${parent?.uniquename ?? '(id)'}（${parent?.version ?? '?'}）\n\n合并后补丁记录被删除，父解决方案版本升级为补丁版本；不可撤销。`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'DeleteAndPromote',
          body: { UniqueName: patch },
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        return textOut(`已把补丁 ${patch} 合并进 ${parent?.uniquename ?? '父解决方案'}（删除补丁记录，父方案版本升至 ${row.version}）。`)
      }

      if (args.action === 'create' || args.action === 'update') {
        assertCapability(config.policy, key, 'solution.write')
        const solution = String(args.solution ?? '').trim()
        if (!solution) throw new DvError('需要 solution（唯一名）。', { code: 'bad-args' })
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `${args.action === 'create' ? '新建' : '更新'}解决方案`,
          question: `${args.action === 'create' ? '创建' : '更新'}解决方案 ${solution}（${key}）？`,
          detail: `环境：${key}（${env.url}）\n名称：${args.friendlyName ?? solution}\n版本：${args.version ?? '1.0.0.0'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        if (args.action === 'create') {
          const publisherName = String(args.publisher ?? '').trim()
          if (!publisherName) throw new DvError('create 需要 publisher（发布者唯一名）。', { code: 'bad-args' })
          const publishers = await runtime.gateway.getAll(key, env, 'publishers', {
            query: { $filter: `uniquename eq '${escape(publisherName)}'`, $select: 'publisherid,uniquename' },
            maxRecords: 2,
            capability: 'metadata.read',
            signal,
            tool: 'dv_solution',
          })
          const publisher = publishers.value[0]
          if (!publisher) throw new DvError(`找不到发布者：${publisherName}`, { code: 'not-found', hint: '发布者需先存在（含前缀）。' })
          await runtime.gateway.request(key, env, {
            method: 'POST',
            path: 'solutions',
            body: {
              uniquename: solution,
              friendlyname: args.friendlyName ?? solution,
              version: args.version ?? '1.0.0.0',
              'publisherid@odata.bind': `/publishers(${publisher.publisherid})`,
            },
            capability: 'solution.write',
            signal,
            tool: 'dv_solution',
          })
          return textOut(`已创建解决方案 ${solution}（${key}）。`)
        }
        const body = {}
        if (args.friendlyName) body.friendlyname = args.friendlyName
        if (args.version) body.version = args.version
        if (Object.keys(body).length === 0) throw new DvError('update 至少需要 friendlyName 或 version。', { code: 'bad-args' })
        const existing = await runtime.gateway.getAll(key, env, 'solutions', {
          query: { $filter: `uniquename eq '${escape(solution)}'`, $select: 'solutionid', $top: '2' },
          maxRecords: 2,
          capability: 'metadata.read',
          signal,
          tool: 'dv_solution',
        })
        const target = existing.value[0]
        if (!target) throw new DvError(`没找到解决方案：${solution}`, { code: 'not-found', hint: '先用 dv_solution list 看唯一名。' })
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `solutions(${target.solutionid})`,
          body,
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        return textOut(`已更新解决方案 ${solution}（${key}）。`)
      }

      if (args.action === 'plan-add-components') {
        assertCapability(config.policy, key, 'solution.write')
        const solution = String(args.solution ?? '').trim()
        if (!solution) throw new DvError('需要 solution。', { code: 'bad-args' })
        const components = args.components ?? []
        if (components.length === 0) throw new DvError('需要 components 列表。', { code: 'bad-args' })
        for (const item of components) {
          if (!Number.isInteger(item.type) || item.type <= 0) throw new DvError(`组件类型不合法：${item.type}`, { code: 'bad-args' })
          if (!/^[0-9a-f-]{36}$/i.test(String(item.id))) throw new DvError(`组件 ID 不是 GUID：${item.id}`, { code: 'bad-args' })
        }
        const plan = await createPlan(runtime, { kind: 'solution-add', envKey: key, envUrl: env.url, payload: { solution, components } })
        return textOut(`已准备组件添加计划（未执行）\n计划 ID：${plan.id}\n环境：${key}\n解决方案：${solution}\n组件：\n${describeComponents(plan)}\n\n下一步：action=execute planId=${plan.id} 确认后应用。`)
      }

      if (args.action === 'execute') {
        const plan = await loadPlanChecked(runtime, args.planId)
        assertCapability(config.policy, key, 'solution.write')
        if (plan.kind !== 'solution-add') throw new DvError(`计划 ${plan.id} 不是组件添加计划。`, { code: 'bad-plan' })
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '向解决方案添加组件',
          question: `把 ${plan.payload.components.length} 个组件加入 ${plan.payload.solution}？`,
          detail: `环境：${key}（${env.url}）\n计划：${plan.id}（载荷摘要 ${plan.hash.slice(0, 12)}）\n\n${describeComponents(plan)}`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'solution-add' })
        const added = []
        try {
          for (const item of claimed.payload.components) {
            await runtime.gateway.request(key, env, {
              method: 'POST',
              path: 'AddSolutionComponent',
              body: { ComponentId: item.id, ComponentType: item.type, SolutionUniqueName: claimed.payload.solution, AddRequiredComponents: false, DoNotIncludeSubcomponents: true },
              capability: 'solution.write',
              signal,
              tool: 'dv_solution',
              planId: claimed.id,
            })
            added.push(item.id)
          }
          await finishPlan(runtime, claimed, 'executed', { added })
          return textOut(`已添加 ${added.length} 个组件到 ${claimed.payload.solution}。注意：完整性与依赖问题要导出到目标环境时才会暴露。`)
        } catch (error) {
          await finishPlan(runtime, claimed, 'unknown', { added, error: error?.message ?? String(error) })
          throw error
        }
      }

      if (args.action === 'publish') {
        assertCapability(config.policy, key, 'solution.write')
        const scope = args.publishAll ? '全部自定义' : `实体：${(args.entities ?? []).join(', ') || '（无）'}`
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '发布自定义',
          question: `发布 ${key} 的${args.publishAll ? '全部自定义' : '指定实体'}？`,
          detail: `环境：${key}（${env.url}）\n范围：${scope}\n影响：对终端用户立即可见（可能刷新表单缓存）。`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const entities = (args.entities ?? []).map((e) => assertEntityName(e))
        const parameterXml = args.publishAll
          ? '<importexportxml><entities/><nodes/><securityroles/><optionsets/><dashboards/><workflows/></importexportxml>'
          : `<importexportxml>${entities.map((entity) => `<entities><entity>${entity}</entity></entities>`).join('')}</importexportxml>`
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: args.publishAll ? 'PublishAllXml' : 'PublishXml',
          ...(args.publishAll ? {} : { body: { ParameterXml: parameterXml } }),
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        return textOut(`已发布（${args.publishAll ? 'PublishAllXml' : `PublishXml：${(args.entities ?? []).join(', ')}`}）。`)
      }

      if (args.action === 'export') {
        const solution = String(args.solution ?? '').trim()
        if (!solution) throw new DvError('需要 solution。', { code: 'bad-args' })
        const managed = args.managed === true
        const response = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'ExportSolution',
          body: { SolutionName: solution, Managed: managed },
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        const base64 = response.data?.ExportSolutionFile
        if (!base64) throw new DvError('ExportSolution 没有返回文件。', { code: 'export-failed' })
        const bytes = Buffer.from(base64, 'base64')
        let version = ''
        try {
          const found = await runtime.gateway.request(key, env, {
            path: 'solutions',
            query: { $filter: `uniquename eq '${escape(solution)}'`, $select: 'version', $top: '2' },
            capability: 'metadata.read',
            signal,
            tool: 'dv_solution',
          })
          version = found.data?.value?.[0]?.version ?? ''
        } catch {
          // The version only names the file; the export itself already happened.
        }
        const suffix = `${version ? `_${version}` : ''}${managed ? '_managed' : ''}`
        const target = args.file ? args.file : join(runtime.dataDir, 'artifacts', `${solution}${suffix}.zip`)
        await writeFile(target, bytes)
        return textOut(
          `已导出 ${solution}（${managed ? '托管包' : '非托管包'}，${version || '版本未知'}，${bytes.length} 字节）到 ${target}。`
          + `${managed ? '\n托管包导入到目标环境后不可再改，且不能删除；先在非生产环境验一次。' : ''}`,
        )
      }

      if (args.action === 'import') {
        assertCapability(config.policy, key, 'solution.write')
        if (!args.file) throw new DvError('import 需要 file（zip 路径）。', { code: 'bad-args' })
        const bytes = await readFile(args.file)
        if (bytes.length > 16 * 1024 * 1024) throw new DvError('导入文件超过 16 MB，请改用 Web UI 导入。', { code: 'too-large' })
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '导入解决方案',
          question: `把 ${args.file} 导入 ${key}？`,
          detail: `环境：${key}（${env.url}）\n文件：${bytes.length} 字节\n覆盖未托管自定义：${args.overwrite ? '是' : '否'}\n导入可能改写目标环境的解决方案内容，且不易回滚。`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const response = await runtime.gateway.request(key, env, {
          method: 'POST',
          path: 'ImportSolution',
          body: {
            CustomizationFile: bytes.toString('base64'),
            OverwriteUnmanagedCustomizations: Boolean(args.overwrite),
            PublishWorkflows: false,
            ...(args.importJobId ? { ImportJobId: args.importJobId } : {}),
          },
          capability: 'solution.write',
          signal,
          tool: 'dv_solution',
        })
        const jobId = response.data?.ImportJobId ?? response.data?.importjobid ?? ''
        if (jobId) {
          return textOut(
            `已提交导入（HTTP ${response.status}），导入作业 ${jobId}。`
            + `\n用 dv_job action=get id=${jobId} 看结果；失败时读 error 文本。`
            + '\n大解决方案可能异步处理，作业完成前不要重复导入。',
          )
        }
        return textOut(
          `已提交导入（HTTP ${response.status}），但响应里没有 ImportJobId。`
          + '\n用 dv_job action=list type=203 state=all 找最近一条导入作业，再用 action=get 看结果。',
        )
      }

      if (args.action === 'cancel') {
        const plan = await loadPlanChecked(runtime, args.planId)
        const closed = await cancelPlan(runtime, plan.id, 'cancelled from chat')
        return textOut(`计划 ${plan.id} 已作废（当前：${closed.status}）。`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}

async function loadPlanChecked(runtime, planId) {
  if (!planId) throw new DvError('需要 planId。', { code: 'bad-args' })
  return loadPlan(runtime, planId)
}
