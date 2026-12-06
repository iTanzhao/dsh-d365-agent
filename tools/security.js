/**
 * `dv_security` — user/team roles, directly and partly inherited.
 *
 * Reading membership and role privileges needs `role.admin` (off by default),
 * because who-can-do-what is sensitive in itself. Assign/remove and privilege
 * edits are same-class writes behind an explicit confirmation.
 */
import { DvError } from '../lib/errors.js'
import { json, table } from '../lib/format.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['roles', 'who-has-role', 'user-roles', 'role-privileges', 'assign-role', 'remove-role', 'add-privileges', 'remove-privileges']

const escape = (value) => String(value).replace(/'/g, "''")

const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value))

async function findRole(runtime, key, env, role, signal) {
  if (!role) throw new DvError('需要 role（角色名或 GUID）。', { code: 'bad-args' })
  if (isGuid(role)) return { roleid: role }
  const { value } = await runtime.gateway.getAll(key, env, 'roles', {
    query: { $filter: `name eq '${escape(role)}'`, $select: 'roleid,name,businessunitid,ismanaged' },
    maxRecords: 2,
    capability: 'role.admin',
    signal,
    tool: 'dv_security',
  })
  if (value.length === 0) throw new DvError(`找不到角色：${role}`, { code: 'not-found', hint: '同名角色可按业务部门重复，用 GUID 精确指定。' })
  if (value.length > 1) {
    // Roles repeat per business unit: picking the first one would silently
    // change the wrong department's role.
    throw new DvError(
      `角色名「${role}」不唯一，匹配到 ${value.length} 个（可能跨业务部门）。`,
      {
        code: 'ambiguous-role',
        hint: `用 GUID 指定；候选：${value.map((row) => `${row.roleid}（业务部门 ${row.businessunitid}）`).join('；')}`,
      },
    )
  }
  return value[0]
}

async function findUser(runtime, key, env, user, signal) {
  if (!user) throw new DvError('需要 user（systemuserid、domainname 或姓名）。', { code: 'bad-args' })
  if (isGuid(user)) return { systemuserid: user }
  const filter = user.includes('@')
    ? `domainname eq '${escape(user)}'`
    : `contains(fullname,'${escape(user)}')`
  const { value } = await runtime.gateway.getAll(key, env, 'systemusers', {
    query: { $filter: filter, $select: 'systemuserid,fullname,domainname,isdisabled' },
    maxRecords: 5,
    capability: 'role.admin',
    signal,
    tool: 'dv_security',
  })
  if (value.length === 0) throw new DvError(`找不到用户：${user}`, { code: 'not-found' })
  if (value.length > 1) throw new DvError(`匹配到多个用户：${value.map((row) => `${row.fullname}（${row.domainname}）`).join('；')}`, { code: 'ambiguous', hint: '用 domainname 或 GUID 精确指定。' })
  return value[0]
}

async function findPrivilegeId(runtime, key, env, name, signal) {
  const { value } = await runtime.gateway.getAll(key, env, 'privileges', {
    query: { $filter: `name eq '${escape(name)}'`, $select: 'privilegeid,name' },
    maxRecords: 2,
    capability: 'role.admin',
    signal,
    tool: 'dv_security',
  })
  if (!value[0]) throw new DvError(`找不到权限：${name}`, { code: 'not-found', hint: '用 dv_security action=role-privileges 查看现有名称。' })
  return value[0].privilegeid
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_security',
    description:
      'Inspect security roles and role membership, and change assignments/privileges. Reads need `role.admin`; writes '
      + 'need `security.write` and a confirmation. Names repeat per business unit — pass a roleid/domainname when '
      + 'ambiguous. Prefer adding users to a role over granting privileges one by one.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        role: { type: 'string', description: 'Role name, or roleid GUID when names repeat.' },
        user: { type: 'string', description: 'systemuserid, domainname or full name.' },
        filter: { type: 'string', description: 'For roles: extra OData $filter, e.g. "contains(name,\'Sales\')".' },
        privileges: {
          type: 'array',
          description: 'For add/remove-privileges: privilege names like prvReadAccount.',
          items: { type: 'string' },
        },
        depth: { type: 'string', description: 'For add-privileges: basic (user), local (unit, default), deep, global.' },
        top: { type: 'integer', description: 'Role list cap (default 100).' },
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
      const gateway = runtime.gateway

      if (args.action === 'roles') {
        assertCapability(config.policy, key, 'role.admin')
        const top = Math.min(Number(args.top ?? 100) || 100, 1000)
        const { value } = await gateway.getAll(key, env, 'roles', {
          query: {
            $select: 'roleid,name,ismanaged,businessunitid',
            ...(args.filter ? { $filter: args.filter } : args.role ? { $filter: `contains(name,'${escape(args.role)}')` } : {}),
            $top: String(top),
          },
          maxRecords: top,
          capability: 'role.admin',
          signal,
          tool: 'dv_security',
        })
        return textOut(`${value.length} 个角色\n${table(value, [
          { key: 'name', label: 'name' },
          { key: 'ismanaged', label: 'managed' },
          { key: 'roleid', label: 'roleid' },
        ])}`)
      }

      if (args.action === 'who-has-role') {
        assertCapability(config.policy, key, 'role.admin')
        const roleRow = await findRole(runtime, key, env, args.role, signal)
        const { value } = await gateway.getAll(key, env, 'systemusers', {
          query: {
            $filter: `systemuserroles_association/any(r:r/roleid eq ${roleRow.roleid})`,
            $select: 'fullname,domainname,isdisabled',
          },
          maxRecords: 200,
          capability: 'role.admin',
          signal,
          tool: 'dv_security',
        })
        return textOut(`角色 ${args.role} 有 ${value.length} 个用户\n${table(value, [
          { key: 'fullname', label: 'name' },
          { key: 'domainname', label: 'domain' },
          { key: 'isdisabled', label: 'disabled' },
        ])}`)
      }

      if (args.action === 'user-roles') {
        assertCapability(config.policy, key, 'role.admin')
        const user = await findUser(runtime, key, env, args.user, signal)
        const response = await gateway.request(key, env, {
          path: `systemusers(${user.systemuserid})`,
          query: { $select: 'fullname,domainname,isdisabled,applicationid', $expand: 'systemuserroles_association($select=roleid,name,ismanaged,businessunitid)' },
          capability: 'role.admin',
          signal,
          tool: 'dv_security',
        })
        const roles = response.data?.systemuserroles_association ?? []
        return textOut(`${response.data?.fullname ?? user.systemuserid} 直接持有 ${roles.length} 个角色\n${json(roles.map((role) => ({ name: role.name, roleid: role.roleid, managed: role.ismanaged })))}`)
      }

      if (args.action === 'role-privileges') {
        assertCapability(config.policy, key, 'role.admin')
        const roleRow = await findRole(runtime, key, env, args.role, signal)
        const { value } = await gateway.getAll(key, env, 'roleprivileges', {
          query: {
            $filter: `_roleid_value eq ${roleRow.roleid}`,
            $select: 'roleprivilegeid,privilegedepthmask',
            $expand: 'privilegeid($select=name,privilegeid)',
          },
          maxRecords: 500,
          capability: 'role.admin',
          signal,
          tool: 'dv_security',
        })
        return textOut(`${value.length} 条权限\n${json(value.map((row) => ({ privilege: row.privilegeid?.name, depthMask: row.privilegedepthmask })))}`)
      }

      if (args.action === 'assign-role' || args.action === 'remove-role') {
        assertCapability(config.policy, key, 'security.write')
        const roleRow = await findRole(runtime, key, env, args.role, signal)
        const user = await findUser(runtime, key, env, args.user, signal)
        const assign = args.action === 'assign-role'
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `${assign ? '分配' : '移除'}角色`,
          question: `${assign ? '把' : '从'}角色 ${args.role} ${assign ? '分配给' : '移除'} ${user.fullname ?? user.domainname ?? user.systemuserid}？`,
          detail: `环境：${key}（${env.url}）\n角色：${args.role}（${roleRow.roleid}）\n影响：${assign ? '该用户立即获得该角色的权限。' : '该用户立即失去该角色带来的权限（业务部门范围与直接权限不变）。'}`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const baseUrl = String(env.url).replace(/\/+$/, '')
        if (assign) {
          await gateway.request(key, env, {
            method: 'POST',
            path: `systemusers(${user.systemuserid})/systemuserroles_association/$ref`,
            body: { '@odata.id': `${baseUrl}/api/data/v9.2/roles(${roleRow.roleid})` },
            capability: 'security.write',
            signal,
            tool: 'dv_security',
          })
          return textOut(`已把角色 ${args.role} 分配给 ${user.fullname ?? user.systemuserid}。`)
        }
        await gateway.request(key, env, {
          method: 'DELETE',
          path: `systemusers(${user.systemuserid})/systemuserroles_association/$ref`,
          query: { $id: `${baseUrl}/api/data/v9.2/roles(${roleRow.roleid})` },
          capability: 'security.write',
          signal,
          tool: 'dv_security',
        })
        return textOut(`已从 ${user.fullname ?? user.systemuserid} 移除角色 ${args.role}。`)
      }

      if (args.action === 'add-privileges' || args.action === 'remove-privileges') {
        assertCapability(config.policy, key, 'security.write')
        const roleRow = await findRole(runtime, key, env, args.role, signal)
        const names = (args.privileges ?? []).map(String)
        if (names.length === 0) throw new DvError('需要 privileges（如 prvReadAccount）。', { code: 'bad-args' })
        const depth = args.depth ?? 'local'
        const depthMask = { basic: 1, local: 3, deep: 5, global: 7 }[depth] ?? 3
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `${args.action === 'add-privileges' ? '添加' : '移除'}角色权限`,
          question: `修改角色 ${args.role} 的 ${names.length} 条权限？`,
          detail: `环境：${key}（${env.url}）\n角色：${args.role}（${roleRow.roleid}）\n权限：${names.join(', ')}\n范围：${depth}\n影响：该角色所有持有者的有效权限会随之变化。`,
          exec,
        })
        if (!confirmed) return textOut('已取消。')
        const done = []
        for (const name of names) {
          const privilegeId = await findPrivilegeId(runtime, key, env, name, signal)
          if (args.action === 'add-privileges') {
            await gateway.request(key, env, {
              method: 'POST',
              path: 'roleprivileges',
              body: {
                'privilegeid@odata.bind': `/privileges(${privilegeId})`,
                'roleid@odata.bind': `/roles(${roleRow.roleid})`,
                privilegedepthmask: depthMask,
              },
              capability: 'security.write',
              signal,
              tool: 'dv_security',
            })
            done.push(`+${name}`)
          } else {
            const existing = await gateway.getAll(key, env, 'roleprivileges', {
              query: { $filter: `_roleid_value eq ${roleRow.roleid} and _privilegeid_value eq ${privilegeId}`, $select: 'roleprivilegeid' },
              maxRecords: 10,
              capability: 'role.admin',
              signal,
              tool: 'dv_security',
            })
            for (const row of existing.value) {
              await gateway.request(key, env, {
                method: 'DELETE',
                path: `roleprivileges(${row.roleprivilegeid})`,
                capability: 'security.write',
                signal,
                tool: 'dv_security',
              })
              done.push(`-${name}`)
            }
          }
        }
        return textOut(`已处理 ${done.length} 条：${done.join(', ')}`)
      }

      throw new DvError(`未知 action：${args.action}`, { code: 'bad-action' })
    },
  })
}
