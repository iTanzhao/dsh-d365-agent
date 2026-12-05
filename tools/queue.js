/**
 * `dv_queue` — read queues and their items.
 *
 * Queues are how Dataverse routes work to people and teams. Creating a queue
 * item without routing rules leaves it in limbo, so this tool stays read-only:
 * `list` answers "which queues exist" and `items` answers "what is waiting in
 * this queue". Enqueue/route stays in the UI until we know the team's routing
 * convention.
 */
import { DvError } from '../lib/errors.js'
import { assertRecordKey, json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'items']

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_queue',
    description:
      'Read queues and queue items: which queues exist (and who receives them), and what work is waiting in one queue. '
      + 'Read-only; enqueue/routing is not implemented on purpose. Needs `data.read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to read.' },
        id: { type: 'string', description: 'For items: queue GUID, or a queue name when queue is set.' },
        queue: { type: 'string', description: 'For items: queue name to look up (alternative to id).' },
        top: { type: 'integer', description: 'Rows to return (default 20, max 200).' },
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
      assertCapability(config.policy, key, 'data.read')
      const signal = exec?.signal
      const top = Math.max(1, Math.min(Number(args.top ?? 20) || 20, 200))

      if (args.action === 'list') {
        const { value, truncated, nextLink } = await runtime.gateway.getAll(key, env, 'queues', {
          query: {
            $orderby: 'name asc',
            $select: 'queueid,name,emailaddress,queuetypecode,statecode',
          },
          maxRecords: top,
          signal,
          tool: 'dv_queue',
        })
        return textOut(
          `${value.length} 个队列${truncated ? '（已截断）' : ''}\n`
          + table(value, [
            { key: 'name', label: '队列' },
            { key: 'emailaddress', label: '邮箱' },
            { key: 'queuetypecode', label: '类型' },
            { key: 'statecode', label: '状态' },
          ])
          + `${nextLink ? `\n下一页：${nextLink}` : ''}`,
        )
      }

      // items: resolve queue by id or name
      let queueId
      if (args.id) {
        queueId = assertRecordKey(args.id)
      } else if (args.queue) {
        const found = await runtime.gateway.request(key, env, {
          path: 'queues',
          query: {
            $filter: `name eq '${String(args.queue).replace(/'/g, "''")}'`,
            $select: 'queueid,name',
            $top: '2',
          },
          capability: 'data.read',
          signal,
          tool: 'dv_queue',
        })
        const rows = found.data?.value ?? []
        if (rows.length === 0) {
          throw new DvError(`没找到队列：${args.queue}`, { code: 'not-found', hint: '先用 dv_queue list 看队列名。' })
        }
        queueId = rows[0].queueid
      } else {
        throw new DvError('items 需要 id 或 queue。', { code: 'bad-args', hint: '队列 GUID 或队列名。' })
      }

      const { value, truncated, nextLink } = await runtime.gateway.getAll(key, env, 'queueitems', {
        query: {
          $orderby: 'enteredon desc',
          $filter: `_queueid_value eq ${queueId}`,
          $select: 'queueitemid,_objectid_value,objecttypecode,state,status,enteredon,priority',
        },
        maxRecords: top,
        signal,
        tool: 'dv_queue',
      })
      return textOut(
        `${value.length} 个队列项${truncated ? '（已截断）' : ''}\n${json(value)}`
        + `${nextLink ? `\n下一页：${nextLink}` : ''}`,
      )
    },
  })
}
