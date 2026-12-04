/**
 * `dv_access` — share, unshare and reassign records.
 *
 * Sharing is the classic "grant someone else a record without a role" move:
 * it is a permission-boundary change, so it lives behind `data.access` and its
 * own confirmation card, and the card names the principal and the rights.
 */
import { DvError } from '../lib/errors.js'
import { assertRecordKey } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['grant', 'modify', 'revoke', 'assign', 'check']
const RIGHTS = ['ReadAccess', 'WriteAccess', 'AppendAccess', 'AppendToAccess', 'CreateAccess', 'DeleteAccess', 'ShareAccess', 'AssignAccess']

function setOf(entity) {
  const entityName = String(entity ?? '').trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entityName)) {
    throw new DvError(`无效的表名：${entity}`, { code: 'bad-entity' })
  }
  return /s$/i.test(entityName) ? entityName : `${entityName}s`
}

function parseMask(accessMask) {
  const list = Array.isArray(accessMask) ? accessMask : String(accessMask ?? '').split(/[,\s]+/)
  const cleaned = list.map((item) => String(item).trim()).filter(Boolean)
  for (const right of cleaned) {
    if (!RIGHTS.includes(right)) {
      throw new DvError(`未知权限位：${right}`, { code: 'bad-access-mask', hint: `可用：${RIGHTS.join(', ')}。` })
    }
  }
  if (cleaned.length === 0) throw new DvError('accessMask 不能为空。', { code: 'bad-access-mask' })
  return cleaned.join(',')
}

function principalOf(entity, id) {
  const kind = entity === 'team' ? 'team' : 'systemuser'
  return { '@odata.type': `Microsoft.Dynamics.CRM.${kind}`, [`${kind}id`]: id }
}

/**
 * Dataverse actions like GrantAccess take a *target* entity reference, not
 * `{ targetid, targetentityname }` — and they are unbound, so the record id
 * has to travel inside the body. Resolve the logical name and primary key
 * from metadata instead of guessing (`opportunityid` vs `accountid`).
 */
async function entityTarget(runtime, key, env, entity) {
  const entityName = String(entity ?? '').trim()
  const logical = /s$/i.test(entityName) ? entityName.slice(0, -1) : entityName
  const response = await runtime.gateway.request(key, env, {
    method: 'GET',
    path: `EntityDefinitions(LogicalName='${logical}')`,
    query: { $select: 'LogicalName,PrimaryIdAttribute' },
    capability: 'data.read',
    tool: 'dv_access',
  })
  const data = response?.data ?? {}
  if (!data.LogicalName) {
    throw new DvError(`找不到表定义：${entity}`, { code: 'bad-entity', hint: '传实体逻辑名（account）或集合名（accounts）。' })
  }
  return { logical: data.LogicalName, idName: data.PrimaryIdAttribute ?? `${data.LogicalName}id` }
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_access',
    description:
      'Record-level access: grant or modify share, revoke share, or assign a record to another user/team. '
      + 'Needs `data.access` and always shows a confirmation card naming the principal and rights. '
      + 'Roles and privilege grants are dv_security; deleting records is dv_delete.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'entity', 'id', 'principalId'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'grant / modify / revoke / assign / check (read the principal\'s current access).' },
        entity: { type: 'string', description: 'Entity logical name or collection name.' },
        id: { type: 'string', description: 'Record GUID.' },
        principalId: { type: 'string', description: 'User or team GUID (the principal).' },
        principalEntity: { type: 'string', enum: ['systemuser', 'team'], description: 'Principal kind, default systemuser.' },
        accessMask: { type: 'string', description: 'Comma-separated rights, e.g. "ReadAccess,WriteAccess".' },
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
      assertCapability(config.policy, key, 'data.access')
      const set = setOf(args.entity)
      const recordId = assertRecordKey(args.id)
      const principalId = String(args.principalId ?? '').trim()
      if (!/^[0-9a-fA-F-]{36}$/.test(principalId)) {
        throw new DvError('principalId 需要 GUID。', { code: 'bad-id' })
      }
      const principal = principalOf(args.principalEntity, principalId)
      const target = await entityTarget(runtime, key, env, args.entity)
      const targetRef = { '@odata.type': `Microsoft.Dynamics.CRM.${target.logical}`, [target.idName]: recordId }

      if (args.action === 'check') {
        // RetrievePrincipalAccess is *bound to the principal* (systemuser/team),
        // not to the record: systemusers(<id>)/Microsoft.Dynamics.CRM.RetrievePrincipalAccess(Target=@target)
        const principalSet = args.principalEntity === 'team' ? 'teams' : 'systemusers'
        const response = await runtime.gateway.request(key, env, {
          method: 'GET',
          path: `${principalSet}(${principalId})/Microsoft.Dynamics.CRM.RetrievePrincipalAccess(Target=@target)`,
          query: { '@target': JSON.stringify(targetRef) },
          capability: 'data.access',
          signal: exec?.signal,
          tool: 'dv_access',
        })
        const payload = response?.data ?? {}
        const raw = payload.AccessRights
        const rights = (Array.isArray(raw)
          ? raw.map(String)
          : (typeof raw === 'string' ? raw.split(/[,\s]+/) : []))
          .filter((right) => right && right !== 'None')
        if (raw !== undefined && !Array.isArray(raw) && typeof raw !== 'string') {
          return textOut(`RetrievePrincipalAccess 返回了非数组结构：${JSON.stringify(payload)}`)
        }
        const label = args.principalEntity === 'team' ? '团队' : '用户'
        return textOut(rights.length
          ? `${label} ${principalId} 对 ${set}(${recordId}) 有直接权限：${rights.join(', ')}（不含通过角色/团队继承的权限）。`
          : `${label} ${principalId} 对 ${set}(${recordId}) 没有直接分享权限（可能仍有角色或团队带来的访问）。`)
      }

      if (args.action === 'assign') {
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `分配 ${set}`,
          question: `把 ${set}(${recordId}) 的所有者改为 ${principalId}？`,
          detail: `环境: ${key}（${env.url}）\n新所有者: ${args.principalEntity ?? 'systemuser'} ${principalId}`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        await runtime.gateway.request(key, env, {
          method: 'PATCH',
          path: `${set}(${recordId})`,
          body: { 'ownerid@odata.bind': `/${String(args.principalEntity ?? 'systemuser') === 'team' ? 'teams' : 'systemusers'}(${principalId})` },
          capability: 'data.access',
          signal: exec?.signal,
          tool: 'dv_access',
        })
        return textOut(`已把 ${set}(${recordId}) 分配给 ${principalId}。`)
      }

      const mask = parseMask(args.accessMask)
      const actionName = { grant: 'GrantAccess', modify: 'ModifyAccess', revoke: 'RevokeAccess' }[args.action]
      const confirmed = await runtime.confirm(ctx, exec, {
        header: `${args.action === 'grant' ? '分享' : args.action === 'modify' ? '改分享' : '收回分享'} ${set}`,
        question: `${args.action === 'revoke' ? '收回' : '授予'} ${principalId} 对 ${set}(${recordId}) 的权限（${mask}）？`,
        detail: `环境: ${key}（${env.url}）\n主体: ${args.principalEntity ?? 'systemuser'} ${principalId}\n权限: ${mask}`,
        exec,
      })
      if (!confirmed) return textOut('已取消。')

      const body = args.action === 'revoke'
        ? { Target: targetRef, Revokee: principal }
        : { Target: targetRef, PrincipalAccess: { Principal: principal, AccessMask: mask } }
      await runtime.gateway.request(key, env, {
        method: 'POST',
        path: actionName,
        body,
        capability: 'data.access',
        signal: exec?.signal,
        tool: 'dv_access',
      })
      return textOut(`已执行 ${actionName}：${set}(${recordId}) → ${principalId}（${mask}）。`)
    },
  })
}
