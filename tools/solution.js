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

const ACTIONS = ['list', 'show', 'components', 'create', 'update', 'plan-add-components', 'publish', 'export', 'import', 'execute', 'cancel']

const escape = (value) => String(value).replace(/'/g, "''")

function describeComponents(plan) {
  return plan.payload.components.map((item, index) => `${index + 1}. type ${item.type} / ${item.id}`).join('\n')
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_solution',
    description:
      'Work with solutions: list/show, create/update, add components, publish (PublishAllXml or scoped PublishXml), '
      + 'export/import. Writes need `solution.write`. Removing components is not supported (deliberate: it cannot be '
      + 'undone in the target environment). Published changes reach end users immediately — confirm the scope. '
      + 'Imports return the ImportJobId when the service provides it — follow it with `dv_job`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        solution: { type: 'string', description: 'Solution unique name.' },
        publisher: { type: 'string', description: 'Publisher unique name (required for create).' },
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
        const types = {
          1: '表', 2: '列', 3: '关系', 4: '选项值', 10: '选项集', 20: '安全角色', 26: '视图', 29: '工作流',
          60: '窗体', 61: 'Web 资源', 62: '站点地图', 63: '图表', 70: '字段安全配置', 80: '应用', 300: '其他',
        }
        return textOut(`${solution}（${row.version ?? ''}）：${page.value.length} 个组件${page.truncated ? `（已到 ${limit} 条上限）` : ''}\n${table(
          page.value.map((c) => ({ type: types[c.componenttype] ?? c.componenttype, id: c.objectid, root: c.rootsolutioncomponentid ?? '' })),
          [{ key: 'type', label: '类型' }, { key: 'id', label: '组件' }, { key: 'root', label: 'root' }],
        )}${page.nextLink ? `\n\n下一页（用 page 参数原样传回）：\n${page.nextLink}` : ''}`)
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
