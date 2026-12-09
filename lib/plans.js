/**
 * Plans: the thing a person approves, and the thing execution re-validates.
 *
 * A plan is a JSON file under `<dataDir>/plans/` holding the intended payload
 * plus a hash of (kind, environment, environment URL, payload) and a 10 minute
 * expiry. Approval does not mutate the plan contents, so the plan executed is
 * byte-for-byte the plan displayed; the runner calls `assertPlanUsable` again
 * before the first write and refuses on any mismatch.
 *
 * Single use is enforced by `claimPlan`: it takes a lock file next to the plan,
 * re-reads it under that lock, checks status/expiry/environment/hash again, and
 * persists `status: "executing"` before the caller writes anything. A second
 * runner loses the race and is told so; a runner that dies mid-write leaves an
 * `executing` plan behind, which is reported as "outcome unknown" instead of
 * being silently re-runnable.
 */
import { createHash, randomBytes } from 'node:crypto'
import { open, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureDataDirs, readJson, writeJsonAtomic } from './config.js'
import { planError } from './errors.js'

export const PLAN_TTL_MS = 10 * 60 * 1000

/** Human labels for plan states, for cards and the settings page. */
export const PLAN_STATES = {
  pending: '待执行',
  executing: '执行中',
  executed: '已执行',
  partial: '部分执行',
  failed: '已失败',
  aborted: '已中止',
  cancelled: '已作废',
  unknown: '结果未知',
  resolved: '已核对',
}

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
  const expiresAt = new Date(Date.now() + PLAN_TTL_MS).toISOString()
  const plan = {
    id,
    kind,
    env: envKey,
    envUrl,
    at: new Date().toISOString(),
    expiresAt,
    // The hash binds payload, target environment *and* expiry: flipping a
    // consumed plan back to `pending` or extending its lifetime breaks it.
    hash: planHash({ kind, envKey, envUrl, expiresAt, payload }),
    status: 'pending',
    payload,
  }
  await writeJsonAtomic(planFile(runtime, id), plan)
  return plan
}

/**
 * Give a pending plan a fresh window when approval lands close to expiry.
 *
 * Only `expiresAt` changes; the payload is untouched and the hash is recomputed
 * over the same payload, so the plan that runs is still exactly what the card
 * showed. A plan that is already expired, claimed or finished is left alone —
 * `assertPlanUsable` decides what happens to it.
 */
export async function renewPlan(runtime, plan, { withinMs = 60_000 } = {}) {
  if (plan.status !== 'pending') return plan
  if (Date.parse(plan.expiresAt) - Date.now() > withinMs) return plan
  const expiresAt = new Date(Date.now() + PLAN_TTL_MS).toISOString()
  const renewed = {
    ...plan,
    expiresAt,
    hash: planHash({
      kind: plan.kind,
      envKey: plan.env,
      envUrl: plan.envUrl,
      expiresAt,
      payload: plan.payload,
    }),
  }
  await writeJsonAtomic(planFile(runtime, plan.id), renewed)
  return renewed
}

/** Load one plan by id; the id shape is validated so it cannot escape the dir. */
export async function loadPlan(runtime, id) {  const text = String(id ?? '')
  if (!/^plan-[a-z0-9-]+$/.test(text)) {
    throw planError('计划 id 形状不对。', '使用 plan 动作返回的 id 原样传入。')
  }
  const plan = await readJson(planFile(runtime, text))
  if (!plan) {
    throw planError(`计划 ${text} 不存在。`, '用对应工具的 plan / plan-batch 动作重新生成。')
  }
  return plan
}

const STATUS_HINTS = {
  executing: '上一次执行还没有收尾（可能是进程中断），结果未知。先在设置页“待执行计划”里核对，标记已核对后重新生成计划。',
  executed: '计划已经执行过，不能再执行一次。',
  partial: '计划执行过，但不是全部成功。到设置页“待执行计划”查看逐条结果，不要再直接重跑。',
  failed: '上一次执行失败，计划已关闭。重新生成计划后再执行。',
  aborted: '计划在上一次执行时被中止。重新生成计划后再执行。',
  cancelled: '计划已作废。重新生成计划后再执行。',
  unknown: '上一次执行结果未知（写入中途中断）。先核对数据，在设置页标记已核对后再重新生成计划。',
  resolved: '计划已被人工标记为已核对，不能再执行。',
}

/**
 * Refuse a plan that was consumed, expired, points at another environment, or
 * whose payload changed after creation.
 */
export function assertPlanUsable(plan, { envKey, envUrl }) {
  if (plan.status !== 'pending') {
    const hint = STATUS_HINTS[plan.status]
      ?? '重新生成计划后再执行。'
    throw planError(`计划 ${plan.id} 不是待执行状态（${PLAN_STATES[plan.status] ?? plan.status}）。`, hint)
  }
  // A finished plan whose status was flipped back to `pending` is not a fresh
  // plan: without this check the payload hash would still match and a consumed
  // plan could run twice.
  if (plan.finishedAt) {
    throw planError(`计划 ${plan.id} 已经使用过。`, '重新生成计划后再执行。')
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
  const expected = planHash({
    kind: plan.kind,
    envKey: plan.env,
    envUrl: plan.envUrl,
    expiresAt: plan.expiresAt,
    payload: plan.payload,
  })
  if (expected !== plan.hash) {
    throw planError(`计划 ${plan.id} 的内容与创建时不一致。`, '计划文件被改动；重新生成计划并重新确认。')
  }
}

/**
 * Atomically take a plan for execution.
 *
 * The approval card is shown before this call, so the checks here are the
 * "after the person said yes" pass: the plan may have been cancelled, expired,
 * or already claimed while the card was open. The lock file makes the
 * read-check-write sequence exclusive, so two runners cannot both claim it.
 *
 * @param runtime - plugin runtime.
 * @param id - plan id.
 * @param options - { envKey, envUrl, kind } (kind is optional consistency check).
 * @returns the claimed plan, with status "executing".
 */
const PLAN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** Never build a lock/plan path from an unvalidated id (path traversal). */
function assertPlanId(id) {
  if (!PLAN_ID_RE.test(String(id ?? ''))) {
    throw planError(`计划 id 不合法：${String(id ?? '（空）')}`, '计划 id 由 createPlan 生成，形如 plan-mx8kk0jq-803b0a4e。')
  }
  return String(id)
}

async function withPlanLock(runtime, id, fn) {
  assertPlanId(id)
  await ensureDataDirs(runtime.dataDir)
  const lockFile = join(runtime.dataDir, 'plans', `${id}.lock`)
  let handle
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      handle = await open(lockFile, 'wx')
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (attempt === 0) {
        const info = await stat(lockFile).catch(() => undefined)
        if (info && Date.now() - info.mtimeMs > 60_000) {
          await unlink(lockFile).catch(() => {})
          continue
        }
      }
      throw planError(
        `计划 ${id} 正在被另一个执行占用。`,
        '等那一次执行结束；如果确认它已中断，删掉计划目录下的同名 .lock 文件后再试。',
      )
    }
  }
  try {
    return await fn()
  } finally {
    await handle.close().catch(() => {})
    await unlink(lockFile).catch(() => {})
  }
}

export async function claimPlan(runtime, id, { envKey, envUrl, kind } = {}) {
  return withPlanLock(runtime, id, async () => {
    // Re-read inside the lock: the file on disk is the truth, not the copy the
    // caller loaded before the confirmation card.
    const current = await loadPlan(runtime, id)
    if (kind && current.kind !== kind) {
      throw planError(`计划 ${id} 的类型是 ${current.kind}，不能用这里执行。`, '用生成它的工具执行。')
    }
    assertPlanUsable(current, { envKey, envUrl })
    const claimed = {
      ...current,
      status: 'executing',
      executionId: randomBytes(6).toString('hex'),
      claimedAt: new Date().toISOString(),
    }
    await writeJsonAtomic(planFile(runtime, id), claimed)
    return claimed
  })
}

/**
 * Atomically close a pending plan without executing it.
 *
 * Cancelling is allowed even after expiry: the person is discarding the plan,
 * not asking to use it. The lock keeps a cancel from overwriting a claim that
 * an executor is taking at the same moment.
 */
export async function cancelPlan(runtime, id, reason = 'cancelled') {
  return withPlanLock(runtime, id, async () => {
    const current = await loadPlan(runtime, id)
    if (current.status !== 'pending') {
      throw planError(
        `计划 ${id} 当前状态是 ${PLAN_STATES[current.status] ?? current.status}，不能作废。`,
        '只有待执行的计划可以作废；执行中/结果未知的计划请核对后标记已核对。',
      )
    }
    return writeFinish(runtime, current, 'cancelled', { reason })
  })
}

/** Record the outcome and persist it (a plan is single-use). */
function writeFinish(runtime, plan, status, result) {
  // Tolerate the older `finishPlan(rt, plan, { status })` shape used by tests.
  const normalized = typeof status === 'object' && status !== null
    ? { status: String(status.status ?? 'failed'), result: { ...status, status: undefined } }
    : { status, result }
  const next = {
    ...plan,
    status: normalized.status,
    result: normalized.result,
    finishedAt: new Date().toISOString(),
  }
  return writeJsonAtomic(planFile(runtime, plan.id), next).then(() => next)
}

export async function finishPlan(runtime, plan, status, result) {
  // Lock + re-read: an executor finishing while the settings page resolves the
  // same plan must not overwrite either outcome.
  return withPlanLock(runtime, plan.id, async () => {
    const current = await loadPlan(runtime, plan.id)
    if (plan.executionId && current.executionId && current.executionId !== plan.executionId) {
      throw planError(`计划 ${plan.id} 已被另一次执行接管，不能覆盖它的结果。`, '到设置页核对这条计划的现有记录。')
    }
    return writeFinish(runtime, { ...current }, status, result)
  })
}

/**
 * Close a plan a person has checked by hand. Only an interrupted (`executing`)
 * or outcome-unknown plan can be resolved this way; a pending plan must be
 * cancelled explicitly instead.
 */
export async function resolvePlan(runtime, id, note = '') {
  return withPlanLock(runtime, id, async () => {
    const plan = await loadPlan(runtime, id)
    if (!['executing', 'unknown'].includes(plan.status)) {
      throw planError(
        `计划 ${plan.id} 当前状态是 ${PLAN_STATES[plan.status] ?? plan.status}，不能标记已核对。`,
        '只有执行中/结果未知的计划需要人工核对；待执行的计划请用作废。',
      )
    }
    return writeFinish(runtime, plan, 'resolved', { note: note || 'checked by hand', at: new Date().toISOString() })
  })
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

/**
 * Drop old plan files so the plans directory does not grow without bound.
 *
 * A plan is a short-lived approval token (10 minutes), so keeping a week of
 * history is plenty. Executing/unknown plans are never pruned: they are the
 * only record that a write may have landed, and deleting them silently would
 * erase the evidence someone still has to check.
 * @param runtime - plugin runtime.
 * @param options - { keepDays = 7, keepPerEnv = 200 }.
 */
export async function prunePlans(runtime, { keepDays = 7, keepPerEnv = 200 } = {}) {
  const dir = join(runtime.dataDir, 'plans')
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    return { removed: 0, kept: 0 }
  }
  const plans = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const plan = await readJson(join(dir, name))
    if (plan) plans.push(plan)
  }
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000
  const keep = new Set()
  const perEnv = new Map()
  for (const plan of plans.sort((a, b) => String(b.at).localeCompare(String(a.at)))) {
    if (plan.status === 'executing' || plan.status === 'unknown') {
      keep.add(plan.id)
      continue
    }
    const count = perEnv.get(plan.env) ?? 0
    if (Date.parse(plan.at) >= cutoff || count < keepPerEnv) {
      keep.add(plan.id)
      perEnv.set(plan.env, count + 1)
    }
  }
  let removed = 0
  for (const plan of plans) {
    if (keep.has(plan.id)) continue
    await unlink(join(dir, `${plan.id}.json`)).catch(() => {})
    removed += 1
  }
  return { removed, kept: keep.size }
}
