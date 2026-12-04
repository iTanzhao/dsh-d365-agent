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
import { assertEntityName, assertRecordKey, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { capabilityForRelationship } from '../lib/relationships.js'
import { assertPlanUsable, claimPlan, createPlan, finishPlan, loadPlan } from '../lib/plans.js'
import { resolveEntitySet, resolvePrimaryId } from '../lib/entity-set.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['create', 'update', 'upsert', 'associate', 'disassociate', 'plan-batch', 'execute']
const MAX_BATCH = 1000

/** Short digest of what a card is asking approval for. */
function digestOf(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12)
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

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_write',
    description:
      'Change business records: create one record, update one record, upsert by key, associate/disassociate a '
      + 'relationship link, or plan a batch of up to 1000 records then execute it after confirmation. '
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
        planId: { type: 'string', description: 'For execute: id returned by plan-batch.' },
        onError: { type: 'string', enum: ['abort', 'continue'], description: 'Batch behavior on failure.' },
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

      if (args.action === 'create' || args.action === 'update') {
        const values = assertValues(args.values)
        await preflight(runtime, key)
        const recordId = args.action === 'update' ? assertRecordKey(args.id) : undefined
        if (args.action === 'update' && !recordId) {
          throw new DvError('update 需要 id。', { code: 'bad-args' })
        }
        const shown = json(values)
        const digest = digestOf(values)
        const truncated = shown.includes('已截断')
        const detail = [
          `环境: ${key}（${env.url}）`,
          `操作: ${args.action.toUpperCase()} ${set}${recordId ? `(${recordId})` : ''}`,
          `载荷摘要: sha256:${digest}`,
          '值:',
          shown,
        ]
        if (truncated) {
          detail.push('', '注意：上面显示的内容因过长被截断；批准针对的是上面的摘要。需要逐条核对全文时，改用 plan-batch 生成计划，在设置页“待执行计划”里查看完整载荷。')
        }
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `${args.action === 'create' ? '创建' : '修改'} ${set}`,
          question: `${args.action === 'create' ? '创建一条' : `修改 ${recordId}`} ${args.entity} 记录？`,
          detail: detail.join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消，未写入任何内容。')
        let response
        try {
          response = await runtime.gateway.request(key, env, {
            method: args.action === 'create' ? 'POST' : 'PATCH',
            path: recordId ? `${set}(${recordId})` : set,
            body: values,
            headers: args.action === 'create'
              ? { Prefer: 'return=representation' }
              // Without If-Match a PATCH is an upsert: a wrong id silently
              // CREATES a row and the card's "已更新" would be a lie.
              : { 'If-Match': '*' },
            capability: 'data.write',
            signal,
            tool: 'dv_write',
          })
        } catch (error) {
          if (args.action === 'update' && /^Dataverse 返回 404/.test(String(error?.message ?? ''))) {
            throw new DvError(`记录 ${set}(${recordId}) 不存在，update 不会创建它。`, {
              code: 'record-not-found',
              hint: '核对 id；确实要“存在则更新、不存在则创建”时改用 action=upsert。',
            })
          }
          throw error
        }
        const logical = String(args.entity).replace(/ies$/i, 'y').replace(/s$/i, '')
        const createdId = response.data?.[`${logical}id`] ?? response.data?.accountid ?? response.data?.id
        if (args.action === 'create') {
          return textOut(`已创建：${set}${createdId ? `（${createdId}）` : ''}\n${echoValues(values)}`)
        }
        return textOut(`已更新：${set}(${recordId})`)
      }

      if (args.action === 'upsert') {
        if (!args.id) throw new DvError('upsert 需要 id（GUID 或备用键）。', { code: 'bad-args' })
        const values = assertValues(args.values)
        await preflight(runtime, key)
        const recordKey = assertRecordKey(args.id)
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `Upsert ${set}`,
          question: `按 ${recordKey} 写入 ${args.entity}：存在则更新，不存在则创建？`,
          detail: `环境: ${key}（${env.url}）\n载荷摘要: sha256:${digestOf(values)}\n值:\n${json(values)}`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未写入任何内容。')
        // Native PATCH upsert: without If-Match the platform updates the row or
        // creates it with the key from the URL. The old path did GET-then-POST
        // and reported the requested key even when the created row ignored it.
        const response = await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `${set}(${recordKey})`,
          body: values,
          headers: { Prefer: 'return=representation' },
          capability: 'data.write',
          signal,
          tool: 'dv_write',
        })
        // The platform does not reliably distinguish create from update in the
        // response of a PATCH upsert, so report the write without claiming which.
        return textOut(`已写入（upsert）：${set}(${recordKey})\n平台返回 ${response?.status ?? '?'}`)
      }

      if (args.action === 'associate' || args.action === 'disassociate') {
        if (!args.relationship || !args.targetEntity || !args.targetId) {
          throw new DvError(`${args.action} 需要 relationship / targetEntity / targetId。`, { code: 'bad-args' })
        }
        const recordKey = assertRecordKey(args.id)
        const targetSet = await resolveEntitySet(runtime, key, env, args.targetEntity, { signal, tool: 'dv_write' })
        const targetKey = assertRecordKey(args.targetId)
        const config = await preflight(runtime, key)
        // Some relationships *are* security administration; the class must be
        // `security.write`, not `data.write`, even though the verb is "associate".
        const sensitive = capabilityForRelationship(args.relationship)
        if (sensitive) assertCapability(config.policy, key, sensitive)
        const detail = [
          `环境: ${key}（${env.url}）`,
          `源: ${set}(${recordKey})`,
          `目标: ${targetSet}(${targetKey})`,
          `导航属性: ${args.relationship}`,
        ]
        if (sensitive) {
          detail.push('', '注意：这条关系属于安全配置（角色/团队/字段安全配置文件）。批准后立即改变相关主体的有效权限，影响所有依赖它的用户。')
        }
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `${args.action === 'associate' ? '建立' : '解除'}关系`,
          question: `${args.action === 'associate' ? '关联' : '解除关联'} ${set}(${recordKey}) 与 ${targetSet}(${targetKey})？`,
          detail: detail.join('\n'),
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const link = `${String(env.url).replace(/\/+$/, '')}/api/data/v9.2/${targetSet}(${targetKey})`
        if (args.action === 'associate') {
          await runtime.gateway.request(key, env, {
            method: 'POST',
            path: `${set}(${recordKey})/${args.relationship}/$ref`,
            body: { '@odata.id': link },
            capability: 'data.write',
            signal,
            tool: 'dv_write',
          })
        } else {
          await runtime.gateway.request(key, env, {
            method: 'DELETE',
            path: `${set}(${recordKey})/${args.relationship}/$ref`,
            query: { $id: link },
            capability: 'data.write',
            signal,
            tool: 'dv_write',
          })
        }
        return textOut(`已${args.action === 'associate' ? '关联' : '解除关联'} ${set}(${recordKey}) ↔ ${targetSet}(${targetKey})`)
      }

      if (args.action === 'plan-batch') {
        if (!Array.isArray(args.records) || args.records.length === 0) {
          throw new DvError('plan-batch 需要 records 数组。', { code: 'bad-args', hint: '最多 1000 条。' })
        }
        if (args.records.length > MAX_BATCH) {
          throw new DvError(`批量上限 ${MAX_BATCH} 条，收到 ${args.records.length} 条。`, {
            code: 'batch-too-large',
            hint: '拆分批次，或改用数据迁移流程（dv_import / 数据导入）。',
          })
        }
        await preflight(runtime, key)
        const records = args.records.map((record, index) => ({
          index,
          ...(record.id ? { id: assertRecordKey(record.id) } : {}),
          values: assertValues(record.values),
        }))
        const plan = await createPlan(runtime, {
          kind: 'batch-write',
          envKey: key,
          envUrl: env.url,
          payload: { set, entity: args.entity, records },
        })
        return textOut([
          `计划 ${plan.id}：${records.length} 条记录写入 ${key}（${set}）。`,
          `创建 ${records.filter((record) => !record.id).length} 条，更新 ${records.filter((record) => record.id).length} 条。`,
          '尚未写入。用户确认后用 dv_write action=execute、planId 执行（10 分钟内有效）。',
        ].join('\n'))
      }

      if (args.action === 'execute') {
        if (!args.planId) throw new DvError('execute 需要 planId。', { code: 'bad-args' })
        const plan = await loadPlan(runtime, args.planId)
        if (plan.kind !== 'batch-write') {
          throw new DvError(`计划 ${plan.id} 不是批量写入计划（${plan.kind}）。`, { code: 'plan-kind', hint: '用 dv_write action=plan-batch 生成计划。' })
        }
        assertPlanUsable(plan, { envKey: key, envUrl: env.url })
        await preflight(runtime, key)
        const records = plan.payload.records ?? []
        const creates = records.filter((record) => !record.id).length
        const updates = records.length - creates
        const sample = records.slice(0, 3).map(summarizeRecord).join('\n')
        const onError = args.onError === 'continue' ? 'continue' : 'abort'
        const detail = [
          `计划：${plan.id}（载荷摘要 ${plan.hash.slice(0, 12)}）`,
          `环境：${key}（${env.url}）`,
          `目标：${plan.payload.set}`,
          `创建 ${creates} 条，更新 ${updates} 条。`,
          `失败策略: ${onError === 'abort' ? '遇到失败立即停止' : '继续并记录失败'}。`,
          '',
          '示例（前 3 条，完整载荷可用设置页「待执行计划 → 查看」逐条核对）:',
          sample,
        ]
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `执行批量写入 ${plan.id}`,
          question: `向 ${key}（${env.url}）的 ${plan.payload.set} 写入 ${records.length} 条记录？`,
          detail: detail.join('\n'),
          exec,
        })
        if (!confirmed) return textOut(`已取消执行 ${plan.id}，未写入任何内容。`)

        // Approval happened; claim the plan atomically (re-reads, re-validates
        // status/expiry/env/hash) so a cancel during the card or a second
        // runner cannot slip through.
        const claimed = await claimPlan(runtime, plan.id, { envKey: key, envUrl: env.url, kind: 'batch-write' })
        const outcomes = []
        try {
          const records = claimed.payload.records ?? []
          const primaryId = await resolvePrimaryId(runtime, key, env, claimed.payload.set, { signal, tool: 'dv_write' })
          const operations = records.map((record) => ({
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
            chunkSize: runtime.inline.batchChunkSize ?? 50,
            onError,
          })
          for (let index = 0; index < records.length; index++) {
            const record = records[index]
            const result = results[index]
            if (!result) {
              // Not sent: the batch stopped after an earlier chunk failed.
              outcomes.push({ index: record.index, action: record.id ? 'update' : 'create', status: 'skipped' })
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
        } catch (error) {
          await finishPlan(runtime, claimed, 'unknown', {
            error: error?.message ?? String(error),
            completed: outcomes.filter((item) => item.status === 'ok').length,
          })
          throw error
        }
        const done = outcomes.filter((item) => item.status === 'ok').length
        const failed = outcomes.filter((item) => item.status === 'failed').length
        const skipped = outcomes.filter((item) => item.status === 'skipped').length
        await finishPlan(runtime, claimed, failed > 0 && onError === 'abort' ? 'failed' : 'executed', { outcomes })
        const heading = `批量执行完成：成功 ${done}，失败 ${failed}${skipped ? `，未发送 ${skipped}` : ''}。`
        if ((args.detail ?? 'summary') === 'full') {
          return textOut(`${heading}\n${table(outcomes, [
            { key: 'index', label: '#' },
            { key: 'action', label: '动作' },
            { key: 'id', label: 'id' },
            { key: 'status', label: '结果' },
            { key: 'error', label: '错误' },
          ])}`)
        }
        const shown = outcomes.filter((item) => item.status !== 'ok').slice(0, 10)
        const pointer = `完整逐条结果在设置页「待执行计划 → 查看」（计划 ${claimed.id}）；加 detail="full" 可在此直接打印。`
        const failures = shown.length
          ? `\n失败/未发送样例（最多 10 条）:\n${table(shown, [
              { key: 'index', label: '#' },
              { key: 'action', label: '动作' },
              { key: 'id', label: 'id' },
              { key: 'status', label: '结果' },
              { key: 'error', label: '错误' },
            ])}`
          : ''
        return textOut(`${heading}\n${pointer}${failures}`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action', hint: `可用：${ACTIONS.join(', ')}。` })
    },
  })
}
