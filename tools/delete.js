/**
 * `dv_delete` — delete records.
 *
 * Two modes, both gated by `data.delete`:
 *
 * 1. `ids` / `record`: the caller names the rows. One card, one confirmation,
 *    ids only (at most 1000). Never a filter: a filter typed in a chat message
 *    can drift from what the person believes it means.
 * 2. `plan-filter` → `execute`: a filter is allowed only through the plan
 *    flow. The plan is a preview — the matching count and a sample of ids are
 *    shown before anything is deleted — and execution re-evaluates the filter,
 *    so the rows deleted are the rows that match at execution time, capped
 *    (default 5000) so a broad filter cannot quietly empty a table.
 *
 * Cascade behavior always follows the relationship's cascade configuration,
 * which is why every card names the environment and the count instead of
 * pretending deletion is scoped to the listed rows.
 */
import { DvError } from '../lib/errors.js'
import { assertRecordKey, table } from '../lib/format.js'
import { assertPlanUsable, claimPlan, createPlan, finishPlan, loadPlan } from '../lib/plans.js'
import { resolveEntityInfo, resolveEntitySet } from '../lib/entity-set.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const MAX_IDS = 1000
const MAX_FILTER = 5000
const SAMPLE = 10

function chunk(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function filterOf(value) {
  const text = String(value ?? '').trim()
  if (!text) {
    throw new DvError('按筛选删除需要 filter（OData $filter 表达式，不带 $filter= 前缀）。', {
      code: 'bad-args',
      hint: '例如 "statecode eq 0 and createdon lt 2025-01-01"。',
    })
  }
  return text
}

/**
 * Resolve the set name and primary id attribute from metadata instead of
 * assuming `<entity>id`: custom tables and irregular plurals (opportunities)
 * make the guess wrong, and a wrong `$select` would be the third
 * "property not found" in a row.
 */
async function entityInfo(runtime, key, env, entity, signal) {
  return resolveEntityInfo(runtime, key, env, entity, { signal, tool: 'dv_delete' })
}

async function matching(runtime, key, env, set, idName, filter, top, signal, { sampling = false } = {}) {
  // Follow pages instead of a single `$top` request: a server-side page size
  // smaller than our budget used to return a short list that looked complete,
  // and the caller then deleted "all" of them.
  const page = await runtime.gateway.getAll(key, env, set, {
    query: { $select: idName, $filter: filter },
    maxRecords: top,
    signal,
    tool: 'dv_delete',
  })
  const ids = page.value.map((row) => row?.[idName]).filter(Boolean)
  if (page.truncated || ids.length !== page.value.length) {
    // A deliberate sample asks for `top` rows only; a short page is expected.
    if (sampling) return ids
    throw new DvError(`按条件读回的记录不完整：最多只取到 ${top} 条。`, {
      code: 'filter-too-large',
      hint: '收窄 filter 或调高 max（上限 5000），重新生成计划；不要用不完整的清单删除。',
    })
  }
  return ids
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_delete',
    description:
      'Delete records: by explicit ids (at most 1000, one confirmation), or by a filter through the plan flow '
      + '(`plan-filter` returns a preview with count and sample ids; `execute` re-evaluates the filter and deletes, '
      + '`max` capped at 5000 by default). Cascades follow each relationship\'s cascade setting, so related rows may '
      + 'be removed too. Needs `data.delete`; resolving the entity set also reads `metadata.read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity'],
      properties: {
        action: {
          type: 'string',
          enum: ['ids', 'record', 'plan-filter', 'execute'],
          description: 'ids/record: explicit rows, confirmed here; plan-filter: preview rows matching a filter; execute: run a pending plan.',
        },
        entity: { type: 'string', description: 'Entity logical name (account) or collection name (accounts).' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Up to 1000 record GUIDs (action=ids).' },
        id: { type: 'string', description: 'Single record GUID for action=record.' },
        filter: { type: 'string', description: 'OData $filter expression (action=plan-filter), without the $filter= prefix.' },
        max: { type: 'integer', description: `Safety cap for plan-filter (default 5000, max 5000).` },
        planId: { type: 'string', description: 'Plan id returned by action=plan-filter (action=execute).' },
        detail: {
          type: 'string',
          enum: ['summary', 'full'],
          description: 'summary (default) prints counts plus up to 10 non-ok rows; full prints every row.',
        },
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
      assertCapability(config.policy, key, 'data.delete')

      if (args.action === 'plan-filter') return planFilter({ runtime, key, env, args, exec, ctx })
      if (args.action === 'execute') return executePlan({ runtime, key, env, args, exec, ctx })

      const set = await resolveEntitySet(runtime, key, env, args.entity, { signal: exec?.signal, tool: 'dv_delete' })

      const listed = args.action === 'ids' ? (args.ids ?? []) : [args.id]
      const ids = listed.filter((value) => value !== undefined && value !== null).map(assertRecordKey)
      if (ids.length === 0) throw new DvError('没有要删除的记录 id。', { code: 'bad-args', hint: '提供 ids 数组或 id。' })
      if (ids.length > MAX_IDS) {
        throw new DvError(`一次最多删除 ${MAX_IDS} 条，收到 ${ids.length} 条。`, { code: 'batch-too-large' })
      }

      const confirmed = await runtime.confirm(ctx, exec, {
        header: `删除 ${set}`,
        question: `删除 ${key}（${env.url}）中的 ${ids.length} 条 ${set} 记录？`,
        detail: `ids:\n${ids.slice(0, 20).join('\n')}${ids.length > 20 ? `\n… 共 ${ids.length} 条` : ''}\n\n注意：级联删除按关系设置生效，相关记录可能一并删除；按条件删除请改用 action=plan-filter 的预览流程。`,
        exec,
      })
      if (!confirmed) return textOut('已取消，未删除任何记录。')

      const operations = ids.map((id) => ({ method: 'DELETE', path: `${set}(${id})`, capability: 'data.delete', id }))
      const results = await runtime.gateway.batch(key, env, operations, {
        capability: 'data.delete',
        signal: exec?.signal,
        tool: 'dv_delete',
      })
      const outcomes = ids.map((id, index) => {
        const result = results[index]
        if (!result) return { index, id, status: 'unknown', error: '未收到该条结果（前块失败或响应不完整），请核对后再重试。' }
        if (result.ok) return { index, id, status: 'deleted' }
        const message = result.data?.error?.message ?? (result.text ? String(result.text).slice(0, 200) : `HTTP ${result.status}`)
        return { index, id, status: 'failed', error: message }
      })
      const deleted = outcomes.filter((item) => item.status === 'deleted').length
      const unknown = outcomes.filter((item) => item.status === 'unknown').length
      const failed = outcomes.filter((item) => item.status === 'failed').length
      const heading = `删除完成：成功 ${deleted}，失败 ${failed}${unknown ? `，结果未知 ${unknown}` : ''}。`
      if ((args.detail ?? 'summary') === 'full') {
        return textOut(`${heading}\n${table(outcomes, [
          { key: 'index', label: '#' },
          { key: 'id', label: 'id' },
          { key: 'status', label: '结果' },
          { key: 'error', label: '错误' },
        ])}`)
      }
      const shown = outcomes.filter((item) => item.status !== 'deleted').slice(0, 10)
      const body = shown.length
        ? `\n失败样例（最多 10 条）:\n${table(shown, [
            { key: 'id', label: 'id' },
            { key: 'status', label: '结果' },
            { key: 'error', label: '错误' },
          ])}`
        : ''
      return textOut(`${heading}${body}`)
    },
  })
}

async function planFilter({ runtime, key, env, args, exec, ctx }) {
  const filter = filterOf(args.filter)
  const info = await entityInfo(runtime, key, env, args.entity, exec?.signal)
  const cap = Math.min(Number.isSafeInteger(args.max) && args.max > 0 ? args.max : MAX_FILTER, MAX_FILTER)
  const count = await runtime.gateway.count(key, env, info.set, { query: { $filter: filter }, signal: exec?.signal, tool: 'dv_delete' })
  if (count > cap) {
    throw new DvError(`筛选匹配 ${count} 条，超过上限 ${cap} 条，未生成计划。`, {
      code: 'too-many-matches',
      hint: '收窄 filter，或显式传 max（上限 5000）；不要靠一次删除清空整表。',
    })
  }
  const sample = await matching(runtime, key, env, info.set, info.idName, filter, Math.min(SAMPLE, count), exec?.signal, { sampling: true })
  const plan = await createPlan(runtime, {
    kind: 'delete-filter',
    envKey: key,
    envUrl: env.url,
    payload: { entity: info.logical, set: info.set, idName: info.idName, filter, cap },
  })
  const lines = [
    '已准备删除计划（未删除任何记录）',
    `计划 ID：${plan.id}`,
    `环境：${key}（${env.url}）`,
    `筛选：${filter}`,
    `匹配：${count} 条（上限 ${cap}）`,
  ]
  if (sample.length) lines.push(`样例 id：\n${sample.join('\n')}${count > sample.length ? `\n… 共 ${count} 条` : ''}`)
  lines.push('', `下一步：核对后用 dv_delete action=execute planId=${plan.id} 执行；计划 10 分钟内有效，执行时会按当前数据重新计算匹配。`)
  return textOut(lines.join('\n'))
}

async function executePlan({ runtime, key, env, args, exec, ctx }) {
  if (!args.planId) throw new DvError('需要 planId。', { code: 'bad-args' })
  const plan = await loadPlan(runtime, args.planId)
  if (plan.kind !== 'delete-filter') {
    throw new DvError(`计划 ${plan.id} 不是删除计划（${plan.kind}）。`, { code: 'plan-kind', hint: '用 dv_delete action=plan-filter 生成删除计划。' })
  }
  assertPlanUsable(plan, { envKey: key, envUrl: env.url })
  const payload = plan.payload ?? {}
  const { filter, cap } = payload
  const info = await entityInfo(runtime, key, env, payload.entity ?? args.entity, exec?.signal)
  if (payload.set !== info.set) {
    throw new DvError(`计划 ${plan.id} 针对的是 ${payload.set ?? '?'}，不是 ${info.set}。`, { code: 'plan-entity-mismatch' })
  }
  const count = await runtime.gateway.count(key, env, info.set, { query: { $filter: filter }, signal: exec?.signal, tool: 'dv_delete' })
  if (count > cap) {
    await finishPlan(runtime, plan, 'aborted', { reason: 'recount-exceeded-cap', count, cap })
    throw new DvError(`执行前复算匹配 ${count} 条，超过计划上限 ${cap} 条，已中止。`, { code: 'too-many-matches' })
  }

  const sample = count === 0
    ? []
    : await matching(runtime, key, env, info.set, payload.idName ?? info.idName, filter, Math.min(SAMPLE, count), exec?.signal, { sampling: true })
  const detail = [
    `计划：${plan.id}（载荷摘要 ${plan.hash.slice(0, 12)}）`,
    `环境：${key}（${env.url}）`,
    `筛选：${filter}`,
    `当前匹配：${count} 条（上限 ${cap}）`,
  ]
  if (sample.length) detail.push(`样例 id：\n${sample.join('\n')}${count > sample.length ? `\n… 共 ${count} 条` : ''}`)
  detail.push('', '批准后仍会按执行那一刻的数据复算，实际删除条数以复算为准；级联删除按关系设置生效，相关记录可能一并删除。')
  const confirmed = await runtime.confirm(ctx, exec, {
    header: `按筛选删除 ${info.set}`,
    question: `删除 ${key}（${env.url}）中匹配「${filter}」的 ${count} 条记录？`,
    detail: detail.join('\n'),
    exec,
  })
  if (!confirmed) return textOut(`已取消，计划 ${plan.id} 仍然可用（10 分钟内有效）。`)

  // Approval happened; now re-read + re-validate + claim atomically. The plan
  // may have been cancelled, expired, or claimed by another run while the card
  // was open. Claiming before the zero check keeps a concurrent cancel from
  // being overwritten by "executed".
  const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'delete-filter' })
  const outcomes = []
  try {
    const recount = await runtime.gateway.count(key, env, info.set, { query: { $filter: filter }, signal: exec?.signal, tool: 'dv_delete' })
    if (recount > cap) {
      await finishPlan(runtime, claimed, 'aborted', { reason: 'recount-exceeded-cap', count: recount, cap })
      throw new DvError(`批准后复算匹配 ${recount} 条，超过计划上限 ${cap} 条，已中止。`, { code: 'too-many-matches' })
    }
    if (recount === 0) {
      await finishPlan(runtime, claimed, 'executed', { deleted: 0 })
      return textOut('批准后复算匹配 0 条，没有记录需要删除。')
    }
    const ids = await matching(runtime, key, env, info.set, payload.idName ?? info.idName, filter, recount, exec?.signal)
    for (const batch of chunk(ids, MAX_IDS)) {
      const operations = batch.map((id) => ({ method: 'DELETE', path: `${info.set}(${id})`, capability: 'data.delete', id }))
      const results = await runtime.gateway.batch(key, env, operations, {
        capability: 'data.delete',
        signal: exec?.signal,
        tool: 'dv_delete',
        planId: claimed.id,
      })
      for (let index = 0; index < batch.length; index++) {
        const id = batch[index]
        const result = results[index]
        if (!result) {
          outcomes.push({ id, status: 'unknown', error: '未收到该条结果（前块失败或响应不完整），请核对后再重试。' })
          continue
        }
        if (result.unknown) {
          outcomes.push({ id, status: 'unknown', error: result.error ?? '响应不完整，结果不可信。' })
        } else if (result.skipped) {
          outcomes.push({ id, status: 'skipped', error: result.error ?? '未发送（执行已中止）。' })
        } else if (result.ok) {
          outcomes.push({ id, status: 'deleted' })
        } else {
          const message = result.data?.error?.message ?? (result.text ? String(result.text).slice(0, 200) : `HTTP ${result.status}`)
          outcomes.push({ id, status: 'failed', error: message })
        }
      }
    }
  } catch (error) {
    // The guard already recorded `aborted`; do not overwrite it with "unknown"
    // (nothing was deleted, so "may be half-changed" would be a lie).
    if (error?.code === 'too-many-matches') throw error
    // Some rows may already be gone: record "unknown", never leave the plan
    // looking runnable, so a retry cannot delete twice.
    await finishPlan(runtime, claimed, 'unknown', {
      error: error?.message ?? String(error),
      attempted: outcomes.length,
      completed: outcomes.filter((item) => item.status === 'deleted').length,
    })
    throw error
  }

  const deleted = outcomes.filter((item) => item.status === 'deleted').length
  const unknown = outcomes.filter((item) => item.status === 'unknown').length
  const skipped = outcomes.filter((item) => item.status === 'skipped').length
  const failed = outcomes.length - deleted - unknown - skipped
  // A result we never saw is not a failure we can retry safely: leave the plan
  // in `unknown` so it is not silently re-runnable. A clear failure is
  // `partial`, never a clean `executed`.
  const status = unknown > 0 ? 'unknown' : failed > 0 ? 'partial' : 'executed'
  await finishPlan(runtime, claimed, status, { deleted, failed, unknown, skipped, filter })
  const lines = [`删除完成（计划 ${claimed.id}）：成功 ${deleted}，失败 ${failed}${unknown ? `，结果未知 ${unknown}` : ''}${skipped ? `，未发送 ${skipped}` : ''}。`, `筛选：${filter}`]
  if (failed) lines.push(table(outcomes.filter((item) => item.status === 'failed'), [
    { key: 'id', label: 'id' },
    { key: 'error', label: '错误' },
  ]))
  return textOut(lines.join('\n'))
}
