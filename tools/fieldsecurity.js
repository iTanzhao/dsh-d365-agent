/**
 * `dv_fieldsecurity` — field security profiles (`fieldsecurityprofile`) and
 * column-level permissions (`fieldpermission`).
 *
 * A field security profile grants Read / Create / Update on **secured columns**
 * to the users and teams attached to it. Two facts were verified against a real
 * org before writing this tool:
 *
 * - `canread` / `cancreate` / `canupdate` / `canreadunmasked` are **picklists**
 *   (0 = 否, 4 = 是), not booleans; sending `true` is rejected by the OData
 *   deserializer and `canreadunmasked` is SystemRequired, so it always travels.
 * - A permission row can only be created for a column whose `IsSecured` is
 *   true. Otherwise the platform answers 0x8004f508 ("… is NOT secured for
 *   entity fieldpermission") — the tool checks that up front and says how to
 *   fix it instead of letting the 400 surface raw.
 *
 * Profiles attach to users/teams through the `systemuserprofiles_association`
 * and `teamprofiles_association` relationships. `check` reads a user's profile
 * memberships and merges the permissions granted by all of them.
 */
import { DvError } from '../lib/errors.js'
import { assertCapability } from '../lib/policy.js'
import { textOut } from '../lib/tool-runtime.js'
import { table } from '../lib/format.js'

const ACTIONS = ['list', 'check', 'grant', 'revoke', 'assign']
const isGuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? ''))
const YES = 4
const NO = 0
const pick = (flag) => (flag === false ? NO : YES)

const PERMISSION_FIELDS = 'fieldpermissionid,entityname,attributelogicalname,canread,cancreate,canupdate,canreadunmasked,_fieldsecurityprofileid_value'

function permLabels(value) {
  if (value === YES) return '是'
  if (value === NO) return '否'
  return String(value ?? '')
}

function rowLine(entity, column, read, create, update) {
  return `${entity}.${column}  读:${read === true ? '是' : '否'}  建:${create === true ? '是' : '否'}  改:${update === true ? '是' : '否'}`
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_fieldsecurity',
    description:
      'Manage field security profiles and column permissions. Actions: list (profiles, or one profile\'s column '
      + 'permissions), check (a user\'s effective column read/write/create through all their profiles), grant (set '
      + 'read/create/update on a secured column), revoke (remove a permission row), assign (attach a user to a '
      + 'profile). A column must have field security enabled before a permission can exist; the tool checks that '
      + 'and explains the fix. Writes need `data.write` / `data.delete`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'list / check / grant / revoke / assign.' },
        profile: { type: 'string', description: 'Field security profile: name or fieldsecurityprofileid GUID.' },
        entity: { type: 'string', description: 'Table logical name (grant/revoke).' },
        column: { type: 'string', description: 'Column logical name (grant/revoke).' },
        user: { type: 'string', description: 'systemuserid GUID (check/assign).' },
        canread: { type: 'boolean', description: 'grant: read allowed (default true).' },
        cancreate: { type: 'boolean', description: 'grant: create allowed (default false).' },
        canupdate: { type: 'boolean', description: 'grant: update allowed (default false).' },
        top: { type: 'integer', description: 'Rows to return (1-200, default 50).' },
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
      const action = String(args.action ?? 'list')
      const config = await runtime.cfg()
      const signal = exec?.signal
      const tool = 'dv_fieldsecurity'
      const top = Math.min(Math.max(Number(args.top ?? 50) || 50, 1), 200)
      const request = (opts) => runtime.gateway.request(key, env, { tool, signal, ...opts })
      const esc = (value) => String(value).replace(/'/g, "''")

      const profiles = async () => {
        const response = await request({
          method: 'GET',
          path: 'fieldsecurityprofiles',
          capability: 'data.read',
          query: { $select: 'fieldsecurityprofileid,name,description', $top: 200, $orderby: 'name asc' },
        })
        return response?.data?.value ?? []
      }

      const findProfile = async () => {
        if (!args.profile) throw new DvError('需要 profile（名称或 GUID）。', { code: 'bad-args' })
        const lookup = String(args.profile)
        if (isGuid(lookup)) {
          const response = await request({
            method: 'GET',
            path: `fieldsecurityprofiles(${lookup})`,
            capability: 'data.read',
            query: { $select: 'fieldsecurityprofileid,name' },
          })
          return response?.data
        }
        const response = await request({
          method: 'GET',
          path: 'fieldsecurityprofiles',
          capability: 'data.read',
          query: { $filter: `name eq '${esc(lookup)}'`, $select: 'fieldsecurityprofileid,name', $top: 2 },
        })
        const rows = response?.data?.value ?? []
        if (!rows.length) throw new DvError(`找不到字段安全配置文件「${lookup}」。`, { code: 'profile-not-found', hint: 'action=list 看现有配置文件。' })
        if (rows.length > 1) throw new DvError(`配置文件名称不唯一：${lookup}`, { code: 'ambiguous-profile', hint: '改用 GUID。' })
        return rows[0]
      }

      const userProfiles = async () => {
        const response = await request({
          method: 'GET',
          path: `systemusers(${args.user})/systemuserprofiles_association`,
          capability: 'data.read',
          query: { $select: 'fieldsecurityprofileid,name', $top: 200 },
        })
        return response?.data?.value ?? []
      }

      const columnInfo = async () => {
        if (!args.entity || !args.column) throw new DvError('grant/revoke 需要 entity 和 column。', { code: 'bad-args' })
        const response = await request({
          method: 'GET',
          path: `EntityDefinitions(LogicalName='${esc(args.entity)}')/Attributes(LogicalName='${esc(args.column)}')`,
          capability: 'metadata.read',
          query: { $select: 'LogicalName,AttributeType,IsSecured,CanBeSecuredForRead,CanBeSecuredForCreate,CanBeSecuredForUpdate' },
        })
        return response?.data
      }

      if (action === 'list') {
        if (args.profile) {
          const profile = await findProfile()
          const response = await request({
            method: 'GET',
            path: 'fieldpermissions',
            capability: 'data.read',
            query: {
              $filter: `_fieldsecurityprofileid_value eq ${profile.fieldsecurityprofileid}`,
              $select: PERMISSION_FIELDS,
              $orderby: 'entityname asc,attributelogicalname asc',
              $top: top,
            },
          })
          const rows = (response?.data?.value ?? []).map((row) => ({
            name: `${row.entityname}.${row.attributelogicalname}`,
            read: row.canread === YES ? '是' : '否',
            create: row.cancreate === YES ? '是' : '否',
            update: row.canupdate === YES ? '是' : '否',
            id: row.fieldpermissionid,
          }))
          if (!rows.length) return textOut(`配置文件「${profile.name}」还没有列级权限（或该行没有权限：默认拒绝）。`)
          const body = table(rows, [
            { key: 'name', label: '表.列' },
            { key: 'read', label: '读' },
            { key: 'create', label: '建' },
            { key: 'update', label: '改' },
            { key: 'id', label: '行 id' },
          ])
          return textOut(`配置文件「${profile.name}」（${profile.fieldsecurityprofileid}）的列级权限 ${rows.length} 条：\n${body}\n\n注意：只有启用了字段安全的列才受这些行影响。`)
        }

        const rows = await profiles()
        if (!rows.length) return textOut('这个环境没有字段安全配置文件。')
        const body = table(rows, [
          { label: '名称', key: 'name' },
          { label: '描述', value: (row) => String(row.description ?? ''), width: 40 },
          { label: 'profile id', key: 'fieldsecurityprofileid', width: 38 },
        ])
        return textOut(`环境 ${key} 的字段安全配置文件 ${rows.length} 个：\n${body}\n\n用 action=list profile=<名称> 看它授予了哪些列权限。`)
      }

      if (action === 'check') {
        if (!args.user || !isGuid(args.user)) throw new DvError('check 需要 user（systemuserid GUID）。', { code: 'bad-user' })
        const linked = await userProfiles()
        if (!linked.length) {
          return textOut(`用户 ${args.user} 没有关联任何字段安全配置文件。\n这意味着这些列对 TA 仍按角色权限判断（配置文件只收紧/放开字段级，不会凭空出现）。`)
        }
        assertCapability(config.policy, key, 'data.read')
        const merged = new Map()
        for (const profile of linked) {
          const response = await request({
            method: 'GET',
            path: 'fieldpermissions',
            capability: 'data.read',
            query: {
              $filter: `_fieldsecurityprofileid_value eq ${profile.fieldsecurityprofileid}`,
              $select: PERMISSION_FIELDS,
              $top: 200,
            },
          })
          for (const row of response?.data?.value ?? []) {
            const name = `${row.entityname}.${row.attributelogicalname}`
            const current = merged.get(name) ?? { read: false, create: false, update: false, profiles: [] }
            current.read = current.read || row.canread === YES
            current.create = current.create || row.cancreate === YES
            current.update = current.update || row.canupdate === YES
            current.profiles.push(profile.name)
            merged.set(name, current)
          }
        }
        const names = [...merged.keys()].sort()
        const body = table(names.map((name) => {
          const item = merged.get(name)
          return {
            name,
            read: item.read ? '是' : '否',
            create: item.create ? '是' : '否',
            update: item.update ? '是' : '否',
            profiles: [...new Set(item.profiles)].join('、'),
          }
        }), [
          { key: 'name', label: '表.列' },
          { key: 'read', label: '读' },
          { key: 'create', label: '建' },
          { key: 'update', label: '改' },
          { key: 'profiles', label: '来源配置文件' },
        ])
        return textOut(`用户 ${args.user} 通过字段安全配置文件获得的列级权限：\n${body}\n\n说明：这些只作用于启用了字段安全的列；没出现在上面的 secured 列=没有该配置文件的授权（默认拒绝）。`)
      }

      if (action === 'grant' || action === 'revoke') {
        const profile = await findProfile()
        const info = await columnInfo()
        if (!info) throw new DvError(`找不到列 ${args.entity}.${args.column}。`, { code: 'column-not-found' })
        const response = await request({
          method: 'GET',
          path: 'fieldpermissions',
          capability: 'data.read',
          query: {
            $filter: `_fieldsecurityprofileid_value eq ${profile.fieldsecurityprofileid} and entityname eq '${esc(args.entity)}' and attributelogicalname eq '${esc(args.column)}'`,
            $select: PERMISSION_FIELDS,
            $top: 1,
          },
        })
        const existing = response?.data?.value?.[0]

        if (action === 'revoke') {
          assertCapability(config.policy, key, 'data.delete')
          if (!existing) return textOut(`配置文件「${profile.name}」对 ${args.entity}.${args.column} 本来就没有权限行。`)
          const confirmed = await runtime.confirm(ctx, exec, {
            header: '删除字段级权限',
            question: `从配置文件「${profile.name}」删除 ${args.entity}.${args.column} 的权限？`,
            detail: `环境：${key}（${env.url}）\n删除后该列对该配置文件关联的用户/团队回到"默认拒绝"（只对启用了字段安全的列生效）。`,
            exec,
          })
          if (!confirmed) return textOut('已取消，未删除权限。')
          await request({
            method: 'DELETE',
            path: `fieldpermissions(${existing.fieldpermissionid})`,
            capability: 'data.delete',
          })
          return textOut(`已删除配置文件「${profile.name}」对 ${args.entity}.${args.column} 的权限行（${existing.fieldpermissionid}）。`)
        }

        // grant
        assertCapability(config.policy, key, 'data.write')
        if (info.IsSecured !== true) {
          throw new DvError(`列 ${args.entity}.${args.column} 没有启用字段安全，无法授予字段级权限。`, {
            code: 'column-not-secured',
            hint: '先在表的列属性里打开「字段安全」（或让管理员在经典界面/解决方案里开启），再执行 grant。',
          })
        }
        const canread = pick(args.canread ?? true)
        const cancreate = pick(args.cancreate ?? false)
        const canupdate = pick(args.canupdate ?? false)
        // A secured column does not automatically allow every kind of
        // permission: e.g. systemuser.sharepointemailaddress is secured but
        // refuses CanRead ("CanBeSecuredForRead is false"). Check before the
        // platform rejects the whole row.
        const notAllowed = []
        if (canread === YES && info.CanBeSecuredForRead === false) notAllowed.push('读')
        if (cancreate === YES && info.CanBeSecuredForCreate === false) notAllowed.push('建')
        if (canupdate === YES && info.CanBeSecuredForUpdate === false) notAllowed.push('改')
        if (notAllowed.length) {
          throw new DvError(`列 ${args.entity}.${args.column} 不支持这些字段级权限：${notAllowed.join('、')}。`, {
            code: 'permission-not-allowed',
            hint: '该列的 CanBeSecuredFor* 标记不允许这类字段级权限；换一个列或只授予允许的那几类。用 dv_metadata_read attributes 可查看。',
          })
        }
        const before = existing
          ? `${rowLine(args.entity, args.column, existing.canread === YES, existing.cancreate === YES, existing.canupdate === YES)}（现有）`
          : '（当前没有权限行 = 默认拒绝）'
        const confirmed = await runtime.confirm(ctx, exec, {
          header: existing ? '修改字段级权限' : '授予字段级权限',
          question: `把 ${args.entity}.${args.column} 的字段级权限授予配置文件「${profile.name}」？`,
          detail: `环境：${key}（${env.url}）
现在：${before}
之后：${rowLine(args.entity, args.column, canread === YES, cancreate === YES, canupdate === YES)}
影响：该配置文件关联的用户/团队，在这张表该列上按新权限生效。
读明文（掩码）权限：${existing ? String(existing.canreadunmasked ?? 0) : '0'}（保持现状）`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未改动权限。')

        const body = {
          entityname: args.entity,
          attributelogicalname: args.column,
          canread,
          cancreate,
          canupdate,
          // "Read unmasked" (encrypted columns) accepts 0/1/3, never 4. On an
          // existing row keep whatever was set: editing read/create/update must
          // not silently change how masked values are shown.
          canreadunmasked: existing ? (existing.canreadunmasked ?? 0) : 0,
        }
        if (existing) {
          await request({
            method: 'PATCH',
            path: `fieldpermissions(${existing.fieldpermissionid})`,
            body,
            capability: 'data.write',
          })
          return textOut(`已更新配置文件「${profile.name}」对 ${args.entity}.${args.column} 的权限。\n${rowLine(args.entity, args.column, canread === YES, cancreate === YES, canupdate === YES)}`)
        }
        const created = await request({
          method: 'POST',
          path: 'fieldpermissions',
          body: { ...body, 'fieldsecurityprofileid@odata.bind': `/fieldsecurityprofiles(${profile.fieldsecurityprofileid})` },
          headers: { Prefer: 'return=representation' },
          capability: 'data.write',
        })
        const id = created?.data?.fieldpermissionid ?? '（平台未返回 id）'
        return textOut(`已创建权限行：配置文件「${profile.name}」→ ${args.entity}.${args.column}（${id}）。\n${rowLine(args.entity, args.column, canread === YES, cancreate === YES, canupdate === YES)}`)
      }

      if (action === 'assign') {
        assertCapability(config.policy, key, 'data.write')
        if (!args.user || !isGuid(args.user)) throw new DvError('assign 需要 user（systemuserid GUID）。', { code: 'bad-user' })
        const profile = await findProfile()
        const confirmed = await runtime.confirm(ctx, exec, {
          header: '关联用户到字段安全配置文件',
          question: `把用户 ${args.user} 加入字段安全配置文件「${profile.name}」？`,
          detail: `环境：${key}（${env.url}）\n加入后该用户的列级权限按此配置文件生效（只影响已启用字段安全的列）。`,
          exec,
        })
        if (!confirmed) return textOut('已取消，未关联用户。')
        await runtime.gateway.request(key, env, {
          method: 'POST',
          path: `systemusers(${args.user})/systemuserprofiles_association/$ref`,
          body: { '@odata.id': `${String(env.url).replace(/\/+$/, '')}/api/data/v9.2/fieldsecurityprofiles(${profile.fieldsecurityprofileid})` },
          capability: 'data.write',
          signal,
          tool,
        })
        return textOut(`已把用户 ${args.user} 加入配置文件「${profile.name}」。`)
      }

      throw new DvError(`未知 action：${action}`, { code: 'bad-action', hint: '可用：list / check / grant / revoke / assign。' })
    },
  })
}
