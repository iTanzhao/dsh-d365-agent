/**
 * `dv_delete` — delete explicit records.
 *
 * The design fixes three limits: ids only (never a filter), no filter-based
 * bulk delete, and cascade behavior follows the relationship's cascade
 * configuration — which is exactly why the card names the environment and the
 * count instead of pretending deletion is scoped to the listed rows.
 */
import { DvError } from '../lib/errors.js'
import { assertEntityName, assertRecordKey, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const MAX_IDS = 1000

function setOf(entity) {
  const name = assertEntityName(entity)
  return /s$/i.test(name) ? name : `${name}s`
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_delete',
    description:
      'Delete records by explicit ids (at most 1000). Cascades follow each relationship\'s cascade setting, '
      + 'so related rows may be removed too. Needs `data.delete`; a filter-based delete is intentionally not supported. '
      + 'Use dv_query count first to see what shares this record.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity'],
      properties: {
        action: { type: 'string', enum: ['ids', 'record'], description: 'ids: list of GUIDs; record: one id.' },
        entity: { type: 'string', description: 'Entity logical name (account) or collection name (accounts).' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Up to 1000 record GUIDs.' },
        id: { type: 'string', description: 'Single record GUID for action=record.' },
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
      const set = setOf(args.entity)
      const config = await runtime.cfg()
      assertCapability(config.policy, key, 'data.delete')

      const listed = args.action === 'ids' ? (args.ids ?? []) : [args.id]
      const ids = listed.filter((value) => value !== undefined && value !== null).map(assertRecordKey)
      if (ids.length === 0) throw new DvError('没有要删除的记录 id。', { code: 'bad-args', hint: '提供 ids 数组或 id。' })
      if (ids.length > MAX_IDS) {
        throw new DvError(`一次最多删除 ${MAX_IDS} 条，收到 ${ids.length} 条。`, { code: 'batch-too-large' })
      }

      const confirmed = await runtime.confirm(ctx, exec, {
        header: `删除 ${set}`,
        question: `删除 ${key}（${env.url}）中的 ${ids.length} 条 ${set} 记录？`,
        detail: `ids:\n${ids.slice(0, 20).join('\n')}${ids.length > 20 ? `\n… 共 ${ids.length} 条` : ''}\n\n注意：级联删除按关系设置生效，相关记录可能一并删除；本机不做额外级联，也不提供按条件批量删除。`,
        exec,
      })
      if (!confirmed) return textOut('已取消，未删除任何记录。')

      const outcomes = []
      for (const [index, id] of ids.entries()) {
        try {
          await runtime.gateway.request(key, env, {
            method: 'DELETE',
            path: `${set}(${id})`,
            capability: 'data.delete',
            signal: exec?.signal,
            tool: 'dv_delete',
          })
          outcomes.push({ index, id, status: 'deleted' })
        } catch (error) {
          outcomes.push({ index, id, status: 'failed', error: error?.message ?? String(error) })
        }
      }
      const deleted = outcomes.filter((item) => item.status === 'deleted').length
      return textOut(`删除完成：成功 ${deleted}，失败 ${outcomes.length - deleted}。\n${table(outcomes, [
        { key: 'index', label: '#' },
        { key: 'id', label: 'id' },
        { key: 'status', label: '结果' },
        { key: 'error', label: '错误' },
      ])}`)
    },
  })
}
