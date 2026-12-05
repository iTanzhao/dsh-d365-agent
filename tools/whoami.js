/**
 * `dv_whoami` — which application user a request actually runs as.
 *
 * The answer is the Dataverse application user, not the person who registered
 * the environment: that distinction is exactly what a shared credential hides.
 * Reading it is also the cheapest connectivity test.
 */
import { json, kv } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_whoami',
    description:
      'Show the identity behind the environment credential: WhoAmI ids, the application user record, its roles, '
      + 'and the organization name/version. Needs `data.read`. Use it to prove an environment is connected and to '
      + 'see why a write is refused before guessing.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: [],
      properties: {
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
      const who = await runtime.gateway.request(key, env, {
        path: 'WhoAmI',
        capability: 'data.read',
        signal: exec?.signal,
        tool: 'dv_whoami',
      })
      const userId = who.data?.UserId
      const orgId = who.data?.OrganizationId
      const [settled, version] = await Promise.all([
        Promise.allSettled([
          runtime.gateway.request(key, env, {
            path: `systemusers(${userId})`,
            query: { $select: 'fullname,domainname,isdisabled,applicationid' },
            capability: 'data.read',
            signal: exec?.signal,
            tool: 'dv_whoami',
          }),
          runtime.gateway.request(key, env, {
            path: `systemusers(${userId})/systemuserroles_association`,
            query: { $select: 'name' },
            capability: 'data.read',
            signal: exec?.signal,
            tool: 'dv_whoami',
          }),
          // No $select: organization columns differ per deployment and naming a
          // missing one fails the query (0x80060888). Version comes from
          // RetrieveVersion, not from the organization row.
          runtime.gateway.request(key, env, {
            path: 'organizations',
            query: { $top: 1 },
            capability: 'data.read',
            signal: exec?.signal,
            tool: 'dv_whoami',
          }),
        ]),
        runtime.gateway
          .request(key, env, {
            path: 'RetrieveVersion',
            capability: 'data.read',
            signal: exec?.signal,
            tool: 'dv_whoami',
          })
          .then((result) => result.data?.Version)
          .catch(() => undefined),
      ])
      const value = (result) => (result.status === 'fulfilled' ? result.value.data : undefined)
      const user = value(settled[0])
      const roles = value(settled[1])
      const org = value(settled[2])?.value?.[0]
      const roleNames = (roles?.value ?? []).map((role) => role.name)
      const failedLabels = ['应用用户', '角色', '组织信息']
        .filter((_, index) => settled[index].status === 'rejected')
      return textOut([
        `环境: ${key}（${env.url}）`,
        kv({
          组织: org ? org.name : `（未知：组织信息读取失败；组织 id ${orgId}）`,
          版本: version ?? '（未知）',
          身份类型: user ? (user.applicationid ? '应用用户（application user）' : '普通用户') : '（未知：应用用户读取失败）',
          用户: user ? `${user.fullname ?? ''} <${user.domainname ?? ''}>` : '（未知）',
          '用户 id': userId,
          '应用 id': user?.applicationid,
          角色: roles === undefined
            ? '（未知：角色读取失败，不是“没有角色”）'
            : roleNames.length > 0 ? roleNames.join(', ') : '（无角色）',
        }),
        failedLabels.length
          ? `\n⚠ 部分详情未读到（${failedLabels.join('、')}）：身份本身没问题，通常是应用用户缺读取权限；上面的“未知”不是“空”。`
          : '',
        roles !== undefined && roleNames.length === 0
          ? '\n注意：应用用户没有角色，任何表读取都会 403；先在目标组织里给它分配角色（最小权限）。'
          : '',
        user?.applicationid
          ? '\n身份是应用用户：所有写操作在 Dataverse 审计里都记为这个应用，不区分具体操作人。'
          : '',
      ].filter(Boolean).join('\n'))
    },
  })
}
