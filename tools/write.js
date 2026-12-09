/**
 * `dv_write` — create, update, upsert, associate, and plan-then-execute batch.
 *
 * Single-record actions ask for confirmation on the card that carries the exact
 * payload (the card is the plan). `plan-batch` stores a plan without writing;
 * `execute` shows the count and a sample, then re-validates the plan hash and
 * environment before the first write. A batch is capped at 1000 records: above
 * that it is a migration, not a write.
 */
import { createHash } from 'node:crypto'
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertIdentifier, assertRecordKey, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { capabilityForRelationship } from '../lib/relationships.js'
import { capabilityForEntity } from '../lib/security-entities.js'
import { assertPlanUsable, cancelPlan, claimPlan, createPlan, finishPlan, loadPlan, renewPlan } from '../lib/plans.js'
import { assertValueColumns, withPropertyHints } from '../lib/property-names.js'
import { resolveEntitySet, resolvePrimaryId } from '../lib/entity-set.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['create', 'update', 'upsert', 'associate', 'disassociate', 'plan-batch', 'execute']
const MAX_BATCH = 1000

/** Short digest of what a card is asking approval for. */
function digestOf(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)
}

/**
 * A human handle for a created record — the primary-name value when known, else
 * the first `*name` field, so a list of new ids is readable without a query.
 */
function createdLabel(values, primaryName) {
  if (!values || typeof values !== 'object') return ''
  const direct = primaryName ? values[primaryName] : undefined
  if (typeof direct === 'string' && direct.trim()) return direct.trim().slice(0, 60)
  for (const [key, value] of Object.entries(values)) {
    if (!/name$/i.test(key)) continue
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 60)
  }
  return ''
}

/**
 * One approved single-record write, executed through the same plan machinery as
 * a batch: the payload is frozen in the plan, the card names the plan id and
 * hash, and execution re-reads the plan and claims it atomically. A card that
 * shows a truncated payload therefore still approves an immutable plan — and
 * the plan's full payload is readable in the settings page before executing.
 */
async function approvedWrite(ctx, runtime, exec, { key, env, question, header, detail, payload, perform }) {
  const plan = await createPlan(runtime, { kind: 'write', envKey: key, envUrl: env.url, payload })
  const confirmed = await runtime.confirm(ctx, exec, {
    header,
    question,
    detail: [`计划：${plan.id}（摘要 ${plan.hash.slice(0, 12)}）`, ...detail].join('\n'),
    exec,
  })
  if (!confirmed) {
    await cancelPlan(runtime, plan.id, 'cancelled on confirmation card').catch(() => {})
    return { cancelled: true }
  }
  const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'write' })
  try {
    const result = await perform(claimed.payload)
    await finishPlan(runtime, claimed, 'executed', {})
    return { cancelled: false, result }
  } catch (error) {
    await finishPlan(runtime, claimed, 'unknown', { error: error?.message ?? String(error) }).catch(() => {})
    throw error
  }
}

async function preflight(runtime, envKey) {
  const config = await runtime.cfg()
  assertCapability(config.policy, envKey, 'data.write')
  return config
}

/** Turn `{ 'name@odata.bind': ... }`-free plain values into a writable body. */
function assertValues(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new DvError('values 必须是一个对象。', { code: 'bad-args', hint: '例如 {"name":"Contoso"}。' })
  }
  return values
}

function summarizeRecord(record) {
  return json({ id: record.id, values: record.values }, 500)
}

/** Echo only what was written: the full `return=representation` row is noise. */
function echoValues(values) {
  const parts = []
  for (const [name, value] of Object.entries(values)) {
    if (value === null || value === undefined) {
      parts.push(`${name}=null`)
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      const text = String(value)
      parts.push(`${name}=${text.length > 60 ? `${text.slice(0, 60)}…` : text}`)
    } else {
      const text = JSON.stringify(value)
      parts.push(`${name}=${text.length > 60 ? `${text.slice(0, 60)}…` : text}`)
    }
  }
  return parts.join('，')
}

let tool = null

export function register(ctx, runtime) {
  const definition = withPropertyHints({
    name: 'dv_write',
    description:
      'Change business records: create one record, update one record, upsert by key, associate/disassociate a '
      + 'relationship link, or plan a batch of up to 1000 records and/or 1000 relationship links then execute it after confirmation. '
      + 'Every write is confirmed first and needs `data.write` for that environment; '
      + 'resolving the entity set also reads `metadata.read`. '
      + 'No bulk delete and no delete by filter — that is dv_delete with explicit ids.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        entity: { type: 'string', description: 'Entity logical name (account) or collection name (accounts).' },
        id: { type: 'string', description: 'Record GUID (or alternate key) for update/upsert/associate/disassociate.' },
        values: { type: 'object', description: 'Fields to write; lookups use "field@odata.bind".' },
        relationship: { type: 'string', description: 'Navigation property name for associate/disassociate.' },
        targetEntity: { type: 'string', description: 'Other side collection, e.g. contacts.' },
        targetId: { type: 'string', description: 'Other side GUID.' },
        records: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              values: { type: 'object' },
            },
            required: ['values'],
          },
          description: 'For plan-batch: [{ id?, values }] with at most 1000 entries.',
        },
        links: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              action: { type: 'string', enum: ['associate', 'disassociate'] },
              entity: { type: 'string' },
              id: { type: 'string' },
              relationship: { type: 'string' },
              targetEntity: { type: 'string' },
              targetId: { type: 'string' },
            },
            required: ['action', 'id', 'relationship', 'targetEntity', 'targetId'],
          },
          description:
            'For plan-batch: relationship changes ([{action, id, relationship, targetEntity, targetId, entity?}]) '
            + 'executed in the same confirmed plan as records; at most 1000 entries.',
        },
        planId: { type: 'string', description: 'For execute: id returned by plan-batch.' },
        onError: { type: 'string', enum: ['abort', 'continue'], description: 'Batch behavior on failure.' },
        executeNow: {
          type: 'boolean',
          description: 'For plan-batch: show the full preview on one confirmation card and execute when it is approved. '
            + 'The preview is identical to the two-step `execute` card; a rejection leaves the plan pending (default: false).',
        },
        detail: {
          type: 'string',
          enum: ['summary', 'full'],
          description: 'For execute: summary (default) prints counts plus up to 10 non-ok rows; full prints every row.',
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
      const signal = exec?.signal
      const set = await resolveEntitySet(runtime, key, env, args.entity, { signal, tool: 'dv_write' })
      // Writes to security administration tables need `security.write`, even
      // though they are ordinary POST/PATCH requests. The gateway repeats this
      // check on the path so a caller that skips the tool cannot slip past.
      const config = await runtime.cfg()
      for (const name of [args.entity, set, args.targetEntity]) {
        const security = capabilityForEntity(name)
        if (security && name !== undefined) assertCapability(config.policy, key, security)
      }

      if (args.action === 'create' || args.action === 'update') {
        const values = assertValues(args.values)
        await assertValueColumns(runtime, key, env, args.entity, values, { signal, tool: 'dv_write' })
        await preflight(runtime, key)
        const recordId = args.action === 'update' ? assertRecordKey(args.id) : undefined
        if (args.action === 'update' && !recordId) {
          throw new DvError('update 需要 id。', { code: 'bad-args' })
        }
        const shown = json(values)
        const detail = [
          `环境: ${key}（${env.url}）`,
          `操作: ${args.action.toUpperCase()} ${set}${recordId ? `(${recordId})` : ''}`,
          '值:',
          shown,
        ]
        if (shown.includes('已截断')) {
          detail.push('', '注意：上面显示的载荷因过长被截断。批准针对的是计划里的完整载荷，可在设置页「待执行计划」逐字核对后再执行。')
        }
        const outcome = await approvedWrite(ctx, runtime, exec, {
          key,
          env,
          header: `${args.action === 'create' ? '创建' : '修改'} ${set}`,
          question: `${args.action === 'create' ? '创建一条' : `修改 ${recordId}`} ${args.entity} 记录？`,
          detail,
          payload: { action: args.action, set, entity: args.entity, recordId, values },
          perform: async (frozen) => {
            try {
              return await runtime.gateway.request(key, env, {
                method: frozen.action === 'create' ? 'POST' : 'PATCH',
                path: frozen.recordId ? `${frozen.set}(${frozen.recordId})` : frozen.set,
                body: frozen.values,
                headers: frozen.action === 'create'
                  ? { Prefer: 'return=representation' }
                  // Without If-Match a PATCH is an upsert: a wrong id silently
                  // CREATES a row and the card's "已更新" would be a lie.
                  : { 'If-Match': '*' },
                capability: 'data.write',
                signal,
                tool: 'dv_write',
              })
            } catch (error) {
              if (frozen.action === 'update' && /^Dataverse 返回 404/.test(String(error?.message ?? ''))) {
                throw new DvError(`记录 ${frozen.set}(${frozen.recordId}) 不存在，update 不会创建它。`, {
                  code: 'record-not-found',
                  hint: '核对 id；确实要“存在则更新、不存在则创建”时改用 action=upsert。',
                })
              }
              throw error
            }
          },
        })
        if (outcome.cancelled) return textOut('已取消，未写入任何内容。')
        let createdId
        if (args.action === 'create') {
          try {
            const primaryId = await resolvePrimaryId(runtime, key, env, set, { signal, tool: 'dv_write' })
            createdId = outcome.result?.data?.[primaryId]
          } catch { /* the write already happened; the id is cosmetic */ }
          return textOut(`已创建：${set}${createdId ? `（${createdId}）` : ''}\n${echoValues(values)}`)
        }
        return textOut(`已更新：${set}(${recordId})`)
      }

      if (args.action === 'upsert') {
        if (!args.id) throw new DvError('upsert 需要 id（GUID 或备用键）。', { code: 'bad-args' })
        const values = assertValues(args.values)
        await assertValueColumns(runtime, key, env, args.entity, values, { signal, tool: 'dv_write' })
        await preflight(runtime, key)
        const recordKey = assertRecordKey(args.id)
        const outcome = await approvedWrite(ctx, runtime, exec, {
          key,
          env,
          header: `Upsert ${set}`,
          question: `按 ${recordKey} 写入 ${args.entity}：存在则更新，不存在则创建？`,
          detail: [`环境: ${key}（${env.url}）`, '值:', json(values)],
          payload: { action: 'upsert', set, entity: args.entity, recordKey, values },
          perform: async (frozen) => runtime.gateway.request(key, env, {
            method: 'PATCH',
            path: `${frozen.set}(${frozen.recordKey})`,
            body: frozen.values,
            headers: { Prefer: 'return=representation' },
            capability: 'data.write',
            signal,
            tool: 'dv_write',
          }),
        })
        if (outcome.cancelled) return textOut('已取消，未写入任何内容。')
        // Native PATCH upsert: without If-Match the platform updates the row or
        // creates it with the key from the URL. The response does not reliably
        // say which happened, so report the write without claiming which.
        return textOut(`已写入（upsert）：${set}(${recordKey})\n平台返回 ${outcome.result?.status ?? '?'}`)
      }

      if (args.action === 'associate' || args.action === 'disassociate') {
        if (!args.relationship || !args.targetEntity || !args.targetId) {
          throw new DvError(`${args.action} 需要 relationship / targetEntity / targetId。`, { code: 'bad-args' })
        }
        // The relationship is a path segment, not free text: without this a
        // value like `../contacts(<guid>)#` is normalized by `new URL` into a
        // DELETE of another record, under the `data.write` capability.
        const relationship = assertIdentifier(args.relationship, '导航属性')
        const recordKey = assertRecordKey(args.id)
        const targetSet = await resolveEntitySet(runtime, key, env, args.targetEntity, { signal, tool: 'dv_write' })
        const targetKey = assertRecordKey(args.targetId)
        const config = await preflight(runtime, key)
        // Some relationships *are* security administration; the class must be
        // `security.write`, not `data.write`, even though the verb is "associate".
        const sensitive = capabilityForRelationship(relationship)
        if (sensitive) assertCapability(config.policy, key, sensitive)
        const detail = [
          `环境: ${key}（${env.url}）`,
          `源: ${set}(${recordKey})`,
          `目标: ${targetSet}(${targetKey})`,
          `导航属性: ${relationship}`,
        ]
        if (sensitive) {
          detail.push('', '注意：这条关系属于安全配置（角色/团队/字段安全配置文件）。批准后立即改变相关主体的有效权限，影响所有依赖它的用户。')
        }
        const outcome = await approvedWrite(ctx, runtime, exec, {
          key,
          env,
          header: `${args.action === 'associate' ? '建立' : '解除'}关系`,
          question: `${args.action === 'associate' ? '关联' : '解除关联'} ${set}(${recordKey}) 与 ${targetSet}(${targetKey})？`,
          detail,
          payload: { action: args.action, set, entity: args.entity, recordKey, targetSet, targetKey, relationship },
          perform: async (frozen) => {
            const link = `${String(env.url).replace(/\/+$/, '')}/api/data/v9.2/${frozen.targetSet}(${frozen.targetKey})`
            if (frozen.action === 'associate') {
              return runtime.gateway.request(key, env, {
                method: 'POST',
                path: `${frozen.set}(${frozen.recordKey})/${frozen.relationship}/$ref`,
                body: { '@odata.id': link },
                capability: 'data.write',
                signal,
                tool: 'dv_write',
              })
            }
            return runtime.gateway.request(key, env, {
              method: 'DELETE',
              path: `${frozen.set}(${frozen.recordKey})/${frozen.relationship}/$ref`,
              query: { $id: link },
              capability: 'data.write',
              signal,
              tool: 'dv_write',
            })
          },
        })
        if (outcome.cancelled) return textOut('已取消。')
        return textOut(`已${args.action === 'associate' ? '关联' : '解除关联'} ${set}(${recordKey}) ↔ ${targetSet}(${targetKey})`)
      }

      if (args.action === 'plan-batch') {
        const rawRecords = args.records ?? []
        const rawLinks = args.links ?? []
        if (!Array.isArray(rawRecords) || !Array.isArray(rawLinks)) {
          throw new DvError('plan-batch 的 records / links 必须是数组。', { code: 'bad-args' })
        }
        if (rawRecords.length + rawLinks.length === 0) {
          throw new DvError('plan-batch 需要 records 或 links。', {
            code: 'bad-args',
            hint: '最多 1000 条记录 + 1000 条关系，放在同一个计划里一次确认。',
          })
        }
        if (rawRecords.length > MAX_BATCH) {
          throw new DvError(`批量上限 ${MAX_BATCH} 条，收到 ${rawRecords.length} 条。`, {
            code: 'batch-too-large',
            hint: '拆分批次，或改用数据迁移流程（dv_import / 数据导入）。',
          })
        }
        if (rawLinks.length > MAX_BATCH) {
          throw new DvError(`关系变更上限 ${MAX_BATCH} 条，收到 ${rawLinks.length} 条。`, {
            code: 'batch-too-large',
            hint: '拆分批次再执行。',
          })
        }
        const config = await preflight(runtime, key)
        const records = []
        for (const [index, record] of rawRecords.entries()) {
          const values = assertValues(record.values)
          await assertValueColumns(runtime, key, env, args.entity, values, { signal, tool: 'dv_write' })
          records.push({ index, ...(record.id ? { id: assertRecordKey(record.id) } : {}), values })
        }
        const links = rawLinks.map((link, index) => {
          if (link?.action !== 'associate' && link?.action !== 'disassociate') {
            throw new DvError(`links[${index}].action 必须是 associate 或 disassociate。`, { code: 'bad-args' })
          }
          if (!link.relationship || !link.targetEntity || !link.targetId) {
            throw new DvError(`links[${index}] 需要 relationship / targetEntity / targetId。`, { code: 'bad-args' })
          }
          const linkEntity = link.entity ? assertEntityName(link.entity) : args.entity
          const linkTargetEntity = assertEntityName(link.targetEntity)
          // A relationship or target table that *is* security administration
          // needs the wider class, exactly like the single-link action checks it.
          const sensitive = capabilityForRelationship(link.relationship)
            ?? capabilityForEntity(linkEntity)
            ?? capabilityForEntity(linkTargetEntity)
          if (sensitive) assertCapability(config.policy, key, sensitive)
          return {
            index,
            action: link.action,
            entity: linkEntity,
            id: assertRecordKey(link.id),
            relationship: assertIdentifier(link.relationship, 'relationship'),
            targetEntity: linkTargetEntity,
            targetId: assertRecordKey(link.targetId),
          }
        })
        const plan = await createPlan(runtime, {
          kind: 'batch-write',
          envKey: key,
          envUrl: env.url,
          payload: { set, entity: args.entity, records, links },
        })
        const lines = [`计划 ${plan.id}：写入 ${key}（${set}）。`]
        if (records.length) {
          lines.push(`记录：新建 ${records.filter((record) => !record.id).length} 条，更新 ${records.filter((record) => record.id).length} 条。`)
        }
        if (links.length) {
          lines.push(`关系：建立 ${links.filter((link) => link.action === 'associate').length} 条，解除 ${links.filter((link) => link.action === 'disassociate').length} 条。`)
        }
        lines.push('记录与关系在同一个计划里：确认一次，一起执行。')
        if (args.executeNow === true) {
          // One card instead of two round-trips: the execute path is the same
          // code, so the preview, the hash re-check and the claim are identical.
          return tool.execute({
            action: 'execute',
            entity: set,
            environment: args.environment,
            planId: plan.id,
            onError: args.onError,
            detail: args.detail,
          }, exec)
        }
        lines.push('尚未写入。用户确认后用 dv_write action=execute、planId 执行（10 分钟内有效）；下一次可加 executeNow=true 把预览和执行合成一张确认卡。')
        return textOut(lines.join('\n'))
      }

      if (args.action === 'execute') {
        if (!args.planId) throw new DvError('execute 需要 planId。', { code: 'bad-args' })
        let plan = await loadPlan(runtime, args.planId)
        if (plan.kind !== 'batch-write') {
          throw new DvError(`计划 ${plan.id} 不是批量写入计划（${plan.kind}）。`, { code: 'plan-kind', hint: '用 dv_write action=plan-batch 生成计划。' })
        }
        assertPlanUsable(plan, { envKey: key, envUrl: env.url })
        // Approval can arrive seconds before expiry; renew the window instead of
        // failing at claim time. The payload is untouched and the hash is
        // recomputed over the same content, so what was approved still runs.
        plan = await renewPlan(runtime, plan)
        const config = await preflight(runtime, key)
        // The batch writes to the plan's table, not to whatever `entity` the
        // caller happened to pass alongside the plan id.
        for (const name of [plan.payload.entity, plan.payload.set]) {
          const security = capabilityForEntity(name)
          if (security) assertCapability(config.policy, key, security)
        }
        const records = plan.payload.records ?? []
        const links = plan.payload.links ?? []
        if (records.length === 0 && links.length === 0) {
          throw new DvError(`计划 ${plan.id} 没有可执行的记录或关系。`, { code: 'plan-empty' })
        }
        const creates = records.filter((record) => !record.id).length
        const updates = records.length - creates
        const associates = links.filter((link) => link.action === 'associate').length
        const disassociations = links.length - associates
        const onError = args.onError === 'continue' ? 'continue' : 'abort'
        const detail = [
          `计划：${plan.id}（载荷摘要 ${plan.hash.slice(0, 12)}）`,
          `环境：${key}（${env.url}）`,
          `目标：${plan.payload.set}`,
          ...(records.length ? [`记录：新建 ${creates} 条，更新 ${updates} 条。`] : []),
          ...(links.length ? [`关系：建立 ${associates} 条，解除 ${disassociations} 条。`] : []),
          `失败策略: ${onError === 'abort' ? '遇到失败立即停止' : '继续并记录失败'}。`,
          '',
          ...(records.length
            ? ['记录样例（前 10 条，完整载荷可用设置页「待执行计划 → 查看」逐条核对）:', records.slice(0, 10).map(summarizeRecord).join('\n'), ...(records.length > 10 ? [`… 共 ${records.length} 条，以上为前 10 条。`] : [])]
            : []),
          ...(links.length
            ? ['关系样例（前 10 条）:', links.slice(0, 10).map((link) => `${link.action} ${link.entity}(${link.id}) ↔ ${link.targetEntity}(${link.targetId}) via ${link.relationship}`).join('\n'), ...(links.length > 10 ? [`… 共 ${links.length} 条，以上为前 10 条。`] : [])]
            : []),
          '',
          '记录与关系在同一个计划里，确认后一起执行。',
        ]
        const scope = [
          records.length ? `写入 ${records.length} 条记录` : '',
          links.length ? `变更 ${links.length} 条关系` : '',
        ].filter(Boolean).join('、')
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `执行批量写入 ${plan.id}`,
          question: `向 ${key}（${env.url}）的 ${plan.payload.set} ${scope}？`,
          detail: detail.join('\n'),
          exec,
        })
        if (!confirmed) return textOut(`已取消执行 ${plan.id}，未写入任何内容。`)

        // Approval happened; claim the plan atomically (re-reads, re-validates
        // status/expiry/env/hash) so a cancel during the card or a second
        // runner cannot slip through.
        const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'batch-write' })
        const outcomes = []
        let primaryName = null
        try {
          if (records.length) {
            const claimedRecords = claimed.payload.records ?? []
            const primaryId = creates > 0
              ? await resolvePrimaryId(runtime, key, env, claimed.payload.set, { signal, tool: 'dv_write' })
              : null
            primaryName = primaryId
            const operations = claimedRecords.map((record) => ({
              method: record.id ? 'PATCH' : 'POST',
              path: record.id ? `${claimed.payload.set}(${record.id})` : claimed.payload.set,
              body: record.values,
              headers: record.id ? { 'If-Match': '*' } : { Prefer: 'return=representation' },
              capability: 'data.write',
              record,
            }))
            const results = await runtime.gateway.batch(key, env, operations, {
              capability: 'data.write',
              signal,
              tool: 'dv_write',
              planId: claimed.id,
              onError,
            })
            for (let index = 0; index < claimedRecords.length; index++) {
              const record = claimedRecords[index]
              const result = results[index]
              if (!result) {
                // The batch stopped before this chunk (onError=abort) or the
                // response could not be mapped. A row that was never dispatched
                // is `skipped`, not "may have been written": claiming unknown
                // would send people hunting for writes that never happened.
                outcomes.push({
                  index: record.index,
                  action: record.id ? 'update' : 'create',
                  status: 'skipped',
                  error: '未发送（前面的块失败或执行已中止）。',
                })
                continue
              }
              if (result.unknown) {
                outcomes.push({
                  index: record.index,
                  action: record.id ? 'update' : 'create',
                  status: 'unknown',
                  error: result.error ?? '响应不完整，结果不可信。',
                })
                continue
              }
              if (result.skipped) {
                outcomes.push({
                  index: record.index,
                  action: record.id ? 'update' : 'create',
                  status: 'skipped',
                  error: result.error ?? '未发送（执行已中止）。',
                })
                continue
              }
              if (result.ok) {
                outcomes.push({
                  index: record.index,
                  id: record.id ?? result.data?.[primaryId],
                  action: record.id ? 'update' : 'create',
                  status: 'ok',
                })
              } else {
                const message = result.data?.error?.message ?? (result.text ? String(result.text).slice(0, 200) : `HTTP ${result.status}`)
                outcomes.push({ index: record.index, action: record.id ? 'update' : 'create', status: 'failed', error: message })
              }
            }
          }
          // Relationship changes run one by one through the normal gateway so a
          // single bad link reports its own error instead of poisoning a batch.
          // `onError=abort` means the plan stops at the first failure, and
          // relationship changes are part of the same plan: a failed record
          // batch must not be followed by link writes that assume those ids.
          let aborted = onError === 'abort' && outcomes.some((item) => item.status === 'failed' || item.status === 'unknown')
          for (let position = 0; position < links.length; position++) {
            const link = links[position]
            const outcomeIndex = records.length + position
            if (aborted) {
              outcomes.push({
                index: outcomeIndex,
                action: link.action,
                id: link.id,
                status: 'skipped',
                error: '未发送（前一条变更失败并中止）。',
              })
              continue
            }
            try {
              const sourceSet = link.entity === claimed.payload.entity
                ? claimed.payload.set
                : await resolveEntitySet(runtime, key, env, link.entity, { signal, tool: 'dv_write' })
              const targetSet = await resolveEntitySet(runtime, key, env, link.targetEntity, { signal, tool: 'dv_write' })
              const linkHref = `${String(env.url).replace(/\/+$/, '')}/api/data/v9.2/${targetSet}(${link.targetId})`
              const path = `${sourceSet}(${link.id})/${link.relationship}/$ref`
              if (link.action === 'associate') {
                await runtime.gateway.request(key, env, {
                  method: 'POST',
                  path,
                  body: { '@odata.id': linkHref },
                  capability: 'data.write',
                  signal,
                  tool: 'dv_write',
                  planId: claimed.id,
                })
              } else {
                await runtime.gateway.request(key, env, {
                  method: 'DELETE',
                  path,
                  query: { $id: linkHref },
                  capability: 'data.write',
                  signal,
                  tool: 'dv_write',
                  planId: claimed.id,
                })
              }
              outcomes.push({ index: outcomeIndex, action: link.action, id: link.id, status: 'ok' })
            } catch (error) {
              outcomes.push({
                index: outcomeIndex,
                action: link.action,
                id: link.id,
                status: 'failed',
                error: error?.message ?? String(error),
              })
              if (onError === 'abort') aborted = true
            }
          }
        } catch (error) {
          await finishPlan(runtime, claimed, 'unknown', {
            error: error?.message ?? String(error),
            completed: outcomes.filter((item) => item.status === 'ok').length,
          })
          throw error
        }
        const done = outcomes.filter((item) => item.status === 'ok').length
        const failed = outcomes.filter((item) => item.status === 'failed').length
        const unknown = outcomes.filter((item) => item.status === 'unknown').length
        const skipped = outcomes.filter((item) => item.status === 'skipped').length
        const planStatus = unknown > 0
          ? 'unknown'
          : failed > 0 && done === 0 && onError === 'abort' ? 'failed'
            : failed > 0 ? 'partial' : 'executed'
        await finishPlan(runtime, claimed, planStatus, { outcomes })
        const heading = `批量执行完成：成功 ${done}，失败 ${failed}${unknown ? `，结果未知 ${unknown}` : ''}${skipped ? `，未发送 ${skipped}` : ''}。`
        // Created ids are the handles a follow-up write needs; without them the
        // next step is a search for "the five records I just made".
        const created = outcomes
          .filter((item) => item.status === 'ok' && item.action === 'create' && item.id)
          .map((item) => ({
            index: item.index,
            id: item.id,
            name: createdLabel(claimed.payload.records?.[item.index]?.values, primaryName),
          }))
        const createdSection = created.length
          ? `\n新建记录的 id（按记录数组顺序，可直接用于后续 dv_write / dv_delete）:\n${created.slice(0, 20)
            .map((item) => `  ${item.index + 1}. ${item.id}${item.name ? ` — ${item.name}` : ''}`)
            .join('\n')}${created.length > 20 ? `\n  … 共 ${created.length} 条，完整清单见设置页该计划的逐条结果。` : ''}`
          : ''
        if ((args.detail ?? 'summary') === 'full') {
          return textOut(`${heading}${createdSection}\n${table(outcomes, [
            { key: 'index', label: '#' },
            { key: 'action', label: '动作' },
            { key: 'id', label: 'id' },
            { key: 'status', label: '结果' },
            { key: 'error', label: '错误' },
          ])}`)
        }
        const shown = outcomes.filter((item) => item.status !== 'ok').slice(0, 10)
        const pointer = `完整逐条结果在设置页「待执行计划 → 查看」（计划 ${claimed.id}，已执行计划也在列表里）；加 detail="full" 可在此直接打印。`
        const failures = shown.length
          ? `\n失败/未发送样例（最多 10 条）:\n${table(shown, [
              { key: 'index', label: '#' },
              { key: 'action', label: '动作' },
              { key: 'id', label: 'id' },
              { key: 'status', label: '结果' },
              { key: 'error', label: '错误' },
            ])}`
          : ''
        return textOut(`${heading}${createdSection}\n${pointer}${failures}`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action', hint: `可用：${ACTIONS.join(', ')}。` })
    },
  }, runtime)
  const registered = ctx.tools.register(definition)
  tool = registered ?? definition
  return definition
}
