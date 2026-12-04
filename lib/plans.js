/**
 * Plans: the thing a person approves, and the thing execution re-validates.
 *
 * A plan is a JSON file under `<dataDir>/plans/` holding the intended payload
 * plus a hash of (kind, environment, environment URL, payload) and a 10 minute
 * expiry. Approval does not mutate the plan contents, so the plan executed is
 * byte-for-byte the plan displayed; the runner calls `assertPlanUsable` again
 * before the first write and refuses on any mismatch.
 */
import { createHash, randomBytes } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureDataDirs, readJson, writeJsonAtomic } from './config.js'
import { planError } from './errors.js'

export const PLAN_TTL_MS = 10 * 60 * 1000

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const sorted = {}
    for (const key of Object.keys(value).sort()) sorted[key] = canonical(value[key])
    return sorted
  }
  return value
}

/** Stable hash over exactly the fields a plan may not change. */
export function planHash(core) {
  return createHash('sha256')
    .update(JSON.stringify(canonical(core)))
    .digest('hex')
}

function planFile(runtime, id) {
  return join(runtime.dataDir, 'plans', `${id}.json`)
}

/**
 * Persist a new plan and return it.
 * @param runtime - plugin runtime.
 * @param core - { kind, envKey, envUrl, payload }.
 */
export async function createPlan(runtime, { kind, envKey, envUrl, payload }) {
  await ensureDataDirs(runtime.dataDir)
  const id = `plan-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
  const plan = {
    id,
    kind,
    env: envKey,
    envUrl,
    at: new Date().toISOString(),
    expiresAt: new Date(Date.now() + PLAN_TTL_MS).toISOString(),
    hash: planHash({ kind, envKey, envUrl, payload }),
    status: 'pending',
    payload,
  }
  await writeJsonAtomic(planFile(runtime, id), plan)
  return plan
}

/** Load one plan by id; the id shape is validated so it cannot escape the dir. */
export async function loadPlan(runtime, id) {
  const text = String(id ?? '')
  if (!/^plan-[a-z0-9-]+$/.test(text)) {
    throw planError('计划 id 形状不对。', '使用 plan 动作返回的 id 原样传入。')
  }
  const plan = await readJson(planFile(runtime, text))
  if (!plan) {
    throw planError(`计划 ${text} 不存在。`, '用对应工具的 plan / plan-batch 动作重新生成。')
  }
  return plan
}

/**
 * Refuse a plan that was consumed, expired, points at another environment, or
 * whose payload changed after creation.
 */
export function assertPlanUsable(plan, { envKey, envUrl }) {
  if (plan.status !== 'pending') {
    throw planError(`计划 ${plan.id} 不是待执行状态（${plan.status}）。`, '重新生成计划后再执行。')
  }
  if (Date.parse(plan.expiresAt) < Date.now()) {
    throw planError(`计划 ${plan.id} 已过期。`, '重新生成计划：计划只在 10 分钟内有效。')
  }
  if (plan.env !== envKey || plan.envUrl !== envUrl) {
    throw planError(
      `计划 ${plan.id} 属于环境 ${plan.env}（${plan.envUrl}），与当前目标不一致。`,
      '换回计划对应的环境执行，或在新环境重新生成计划。',
    )
  }
  const expected = planHash({ kind: plan.kind, envKey: plan.env, envUrl: plan.envUrl, payload: plan.payload })
  if (expected !== plan.hash) {
    throw planError(`计划 ${plan.id} 的内容与创建时不一致。`, '计划文件被改动；重新生成计划并重新确认。')
  }
}

/** Record the outcome and persist it (a plan is single-use). */
export async function finishPlan(runtime, plan, status, result) {
  const next = { ...plan, status, result, finishedAt: new Date().toISOString() }
  await writeJsonAtomic(planFile(runtime, plan.id), next)
  return next
}

/**
 * List plans, newest first.
 * @param runtime - plugin runtime.
 * @param filter - { kind?, env?, status? }.
 */
export async function listPlans(runtime, filter = {}) {
  let names = []
  try {
    names = await readdir(join(runtime.dataDir, 'plans'))
  } catch {
    return []
  }
  const plans = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const plan = await readJson(join(runtime.dataDir, 'plans', name))
    if (!plan) continue
    if (filter.kind && plan.kind !== filter.kind) continue
    if (filter.env && plan.env !== filter.env) continue
    if (filter.status && plan.status !== filter.status) continue
    plans.push(plan)
  }
  return plans.sort((a, b) => String(b.at).localeCompare(String(a.at)))
}
