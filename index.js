/**
 * `dsh-d365-agent` — Dataverse tooling for DSH.
 *
 * Thirty-one tools, one gated data path:
 *   dv_env              register environments, test them, read the permission matrix (edits are page-only)
 *   dv_query            count / group / sample / query / fetchxml over business records
 *   dv_write            create / update / upsert / associate, plus plan-batch + execute
 *   dv_delete           delete explicit records (cascade follows relationship settings)
 *   dv_access           grant / modify / revoke / assign record access
 *   dv_state            business state transitions (win, lose, close, reopen)
 *   dv_whoami           which application user and roles a request really runs as
 *   dv_search           full-text search across the organization (needs relevance search on)
 *   dv_org              organization identity and a curated slice of settings (read only)
 *   dv_webresource      list / read / write web resources (code that ships)
 *   dv_metadata_read    tables, columns, forms, views, option sets, relationships
 *   dv_metadata_write   plan then apply schema / form / view changes
 *   dv_solution         solutions, components, publish, export, import
 *   dv_security         roles, members, direct privilege grants
 *   dv_invoke           one platform message; classified messages only
 *   dv_duplicate        duplicate rules, duplicate lookup (RetrieveDuplicates), merge
 *   dv_attachment       files on a record: notes attachments and file/image columns
 *   dv_job              system jobs (asyncoperations): list, inspect, cancel
 *   dv_diag             plug-in trace logs and failed-job summary
 *   dv_audit            audit trail: who changed what, old → new per column
 *   dv_view             create / edit (rename, columns, filter, order-by) / delete system views
 *   dv_workflow         classic workflows / business rules / actions: list, show with triggers
 *   dv_pluginreg        plug-in assemblies, types, steps, images (read only)
 *   dv_import           CSV import via the platform engine (plan → parse → transform → import), CSV export
 *   dv_form             main form FormXml: list / show / add field / remove field / relabel / add tab or section, publish
 *   dv_diff             compare metadata between two environments (tables, columns, option sets, views)
 *   dv_assess           dry-run a solution import against a target environment
 *   dv_fieldsecurity    field security profiles and column-level read/create/update permissions
 *   dv_chart            system/personal charts: list, show the data + presentation XML
 *   dv_dashboard        model-driven app dashboards (systemform type 0): list, show layout XML
 *   dv_sitemap          site map (areas/groups/subareas) and model-driven apps: list/show
 *
 * Every Dataverse request goes through `lib/gateway.js`, which checks the
 * environment's operation-class matrix before it acquires a token. Writes run
 * behind a plan the person approved, and execution re-validates the plan hash
 * and the environment. The tool guard refuses shell/script/web calls that try
 * to reach Dataverse or an Entra token endpoint directly.
 *
 * The permission contract also lives in the system prompt, so the model does
 * not discover the gate only after a failed write; it cannot be disabled from
 * the settings page, because it is code, not configuration.
 */
import { directAccessReason } from './lib/direct-access.js'
import { Runtime } from './lib/tool-runtime.js'
import { registerSkills } from './lib/skill.js'
import { registerRoutes } from './lib/webui.js'
import { register as registerEnv } from './tools/env.js'
import { register as registerQuery } from './tools/query.js'
import { register as registerWrite } from './tools/write.js'
import { register as registerDelete } from './tools/delete.js'
import { register as registerAccess } from './tools/access.js'
import { register as registerState } from './tools/state.js'
import { register as registerWhoami } from './tools/whoami.js'
import { register as registerSearch } from './tools/search.js'
import { register as registerOrg } from './tools/org.js'
import { register as registerWebresource } from './tools/webresource.js'
import { register as registerMetadataRead } from './tools/metadata-read.js'
import { register as registerMetadataWrite } from './tools/metadata-write.js'
import { register as registerSolution } from './tools/solution.js'
import { register as registerSecurity } from './tools/security.js'
import { register as registerInvoke } from './tools/invoke.js'
import { register as registerDuplicate } from './tools/duplicate.js'
import { register as registerAttachment } from './tools/attachment.js'
import { register as registerJob } from './tools/job.js'
import { register as registerDiag } from './tools/diag.js'
import { register as registerAudit } from './tools/audit.js'
import { register as registerView } from './tools/view.js'
import { register as registerWorkflow } from './tools/workflow.js'
import { register as registerPluginreg } from './tools/pluginreg.js'
import { register as registerImport } from './tools/import.js'
import { register as registerForm } from './tools/form.js'
import { register as registerDiff } from './tools/diff.js'
import { register as registerAssess } from './tools/assess.js'
import { register as registerFieldsecurity } from './tools/fieldsecurity.js'
import { register as registerChart } from './tools/chart.js'
import { register as registerDashboard } from './tools/dashboard.js'
import { register as registerSitemap } from './tools/sitemap.js'
import { register as registerActivity } from './tools/activity.js'
import { register as registerQueue } from './tools/queue.js'
import { register as registerTranslate } from './tools/translate.js'

export const name = 'dsh-d365-agent'

/** Tools are required; everything else is looked up optionally. */
export const inject = ['tools']

const CONTRACT = `D365 访问契约（内置规则，不可停用）：
1. 访问 Dataverse 只能通过 dv_* 工具；不要用 shell、脚本或网页工具直接访问 *.dynamics.com 或 Entra 登录端点。
2. 所有写操作（记录、删除、元数据、解决方案、安全、Web 资源）必须先给出计划、等用户确认后再执行；确认被取消就停止，不要换一条路径绕过。
3. 被拒绝（permission-denied / message-unclassified）时，说明是哪个环境的哪个操作类没有开启，请用户到该插件的环境配置页自己勾选；你没有任何修改权限矩阵的工具，不要尝试用 dv_env 改，也不要自行获取令牌或改用其他身份。
4. 批量操作优先用 dv_write 的 plan-batch 或 dv_delete 的 ids 参数，不要逐条循环调用。
5. 不确定表名/字段名时先 dv_metadata_read；不确定当前身份时先 dv_whoami。`

/** Cordis proxy services must be resolved through ctx.get; never spread ctx. */
function serviceOf(ctx, nameOfService) {
  try {
    return typeof ctx.get === 'function' ? ctx.get(nameOfService) : undefined
  } catch {
    return undefined
  }
}

/** Register the tools and the fixed permission contract. */
export function apply(ctx, config = {}) {
  const runtime = new Runtime(config ?? {})

  const systemPrompt = serviceOf(ctx, 'systemPrompt')
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    const disposeSection = systemPrompt.section({
      name: 'd365-agent.contract',
      order: 45,
      text: () => CONTRACT,
    })
    if (typeof ctx.effect === 'function') ctx.effect(() => disposeSection)
  }

  if (ctx.tools && typeof ctx.tools.guard === 'function') {
    const disposeGuard = ctx.tools.guard((execution) => {
      const reason = directAccessReason(execution?.name, execution?.arguments)
      if (!reason) return undefined
      return { reason, info: { name: 'D365DirectAccessBlocked', code: 'direct-access-blocked' } }
    })
    if (typeof ctx.effect === 'function') ctx.effect(() => disposeGuard)
  }

  // One manifest for all tools. Wrapping `register` gives a single list that a
  // duplicate would fail loudly on, and `runtime.toolManifest` lets diagnostics
  // (and the capability-consistency test) see exactly what got registered.
  const toolNames = []
  const toolRegistry = new Proxy(ctx.tools, {
    get(target, prop, receiver) {
      if (prop === 'register') {
        return (definition) => {
          const name = definition?.name
          if (typeof name !== 'string' || !name) throw new Error('工具定义缺少 name')
          if (toolNames.includes(name)) throw new Error(`重复注册工具：${name}`)
          toolNames.push(name)
          return target.register(definition)
        }
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  const toolCtx = new Proxy(ctx, {
    get(target, prop, receiver) {
      if (prop === 'tools') return toolRegistry
      return Reflect.get(target, prop, receiver)
    },
  })
  runtime.toolManifest = toolNames

  const disposers = [
    registerEnv(toolCtx, runtime),
    registerQuery(toolCtx, runtime),
    registerWrite(toolCtx, runtime),
    registerDelete(toolCtx, runtime),
    registerAccess(toolCtx, runtime),
    registerState(toolCtx, runtime),
    registerWhoami(toolCtx, runtime),
    registerSearch(toolCtx, runtime),
    registerOrg(toolCtx, runtime),
    registerWebresource(toolCtx, runtime),
    registerMetadataRead(toolCtx, runtime),
    registerMetadataWrite(toolCtx, runtime),
    registerSolution(toolCtx, runtime),
    registerSecurity(toolCtx, runtime),
    registerInvoke(toolCtx, runtime),
    registerDuplicate(toolCtx, runtime),
    registerAttachment(toolCtx, runtime),
    registerJob(toolCtx, runtime),
    registerDiag(toolCtx, runtime),
    registerAudit(toolCtx, runtime),
    registerView(toolCtx, runtime),
    registerWorkflow(toolCtx, runtime),
    registerPluginreg(toolCtx, runtime),
    registerImport(toolCtx, runtime),
    registerForm(toolCtx, runtime),
    registerDiff(toolCtx, runtime),
    registerAssess(toolCtx, runtime),
    registerFieldsecurity(toolCtx, runtime),
    registerChart(toolCtx, runtime),
    registerDashboard(toolCtx, runtime),
    registerSitemap(toolCtx, runtime),
    registerActivity(toolCtx, runtime),
    registerQueue(toolCtx, runtime),
    registerTranslate(toolCtx, runtime),
  ]

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of disposers) {
        try {
          dispose?.()
        } catch {
          // One failed unregister must not block the rest.
        }
      }
    })
  }

  // Settings-page routes ride the authenticated /api channel. Absent
  // connection service (headless profile) simply means no page.
  const attachRoutes = (host) => {
    let connection
    try {
      connection = typeof host.get === 'function' ? host.get('connection') : undefined
    } catch {
      connection = undefined
    }
    if (!connection) return
    let origin
    try {
      origin = typeof host.get === 'function' ? host.get('webServer')?.getOrigin?.() : undefined
    } catch {
      origin = undefined
    }
    const routeDisposers = registerRoutes({ runtime, connection, origin })
    if (typeof host.effect === 'function') {
      host.effect(() => () => {
        for (const dispose of routeDisposers) {
          try {
            dispose?.()
          } catch {
            // Keep unloading the rest.
          }
        }
      })
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['connection'], attachRoutes)
  attachRoutes(ctx)

  // Local skill discovery reads the config (async); never block apply on it.
  const skillsReady = registerSkills(ctx, runtime)
  if (skillsReady && typeof skillsReady.catch === 'function') skillsReady.catch(() => {})
}
