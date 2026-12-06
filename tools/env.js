/**
 * `dv_env` — the environment registry, plus a read-only view of the matrix.
 *
 * Environments are keyed (dev / test / prod) and each carries its own
 * credential references and its own capability grants. A secret passed to
 * `save` is written to `secrets.json` (0600), never into `config.json`.
 *
 * The matrix itself is edited only in the settings page: a model that can
 * widen its own gate has no gate. `permissions` exists so it can *report*
 * what is granted, not change it.
 *
 * `check` resolves the token and calls WhoAmI, then reads the organization,
 * the application user and its roles: "connected" means a real request came
 * back, not that the URL parses.
 */
import { CLOUDS, invalidateToken, resolveEnvValue } from '../lib/auth.js'
import { removeEnvironmentSecrets, saveEnvironmentSecrets } from '../lib/config.js'
import { describeMatrix } from '../lib/policy.js'
import { cancelPlan, listPlans } from '../lib/plans.js'
import { clearMetaCache } from '../lib/meta-cache.js'
import { DvError } from '../lib/errors.js'
import { json, kv, table } from '../lib/format.js'
import { assertDataverseUrl, textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['list', 'show', 'save', 'remove', 'check', 'permissions']
const CLOUD_NAMES = Object.keys(CLOUDS)

function assertUrl(url) {
  return assertDataverseUrl(url)
}

function normalizeExpiry(value) {
  if (value === undefined || value === null || value === '') return undefined
  const date = new Date(String(value))
  if (Number.isNaN(date.getTime())) {
    throw new DvError(`无法解析凭据到期日：${value}`, { code: 'bad-date', hint: '用 ISO 日期，例如 2027-01-31。' })
  }
  return date.toISOString()
}

async function describeEnv(runtime, config, key, env) {
  const lines = [kv({
    环境: key,
    label: env.label,
    url: env.url,
    cloud: env.cloud ?? 'public',
    默认: config.defaultEnvironment === key ? '是' : '',
    凭据到期: env.credentialExpiresAt,
  })]
  const tenant = await resolveEnvValue(runtime, key, env, 'tenantId').catch(() => undefined)
  const clientId = await resolveEnvValue(runtime, key, env, 'clientId').catch(() => undefined)
  const secret = await resolveEnvValue(runtime, key, env, 'clientSecret').catch(() => undefined)
  lines.push(`tenantId 来源: ${tenant?.source ?? '—'}`)
  lines.push(`clientId: ${clientId?.value ? `${String(clientId.value).slice(0, 8)}…（${clientId.source}）` : '—'}`)
  lines.push(`client secret: ${secret?.value ? `已配置（${secret.source}）` : '未配置'}`)
  return lines.join('\n')
}

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_env',
    description:
      'Environment registry: list, show, save (register or update one environment), remove, check connectivity, '
      + 'view the capability matrix. Changing the matrix is deliberately not a tool: only the person can grant an '
      + 'operation class in the settings page. Secrets are written to secrets.json, never to config.json. '
      + 'Run `list` before answering whether an environment exists; use the dv_* tools for Dataverse work.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        environment: { type: 'string', description: 'Environment key, such as dev.' },
        url: { type: 'string', description: 'For save: https://<org>.crm5.dynamics.com (no /api/data).' },
        label: { type: 'string', description: 'For save: display name.' },
        cloud: { type: 'string', enum: CLOUD_NAMES, description: 'For save: cloud, default public.' },
        tenantId: { type: 'string', description: 'For save: Entra tenant id.' },
        clientId: { type: 'string', description: 'For save: application (client) id of the Dataverse app user.' },
        clientSecret: { type: 'string', description: 'For save: write the secret into secrets.json (shown only as stored).' },
        clearSecret: { type: 'boolean', description: 'For save: delete the stored secret.' },
        tenantIdEnv: { type: 'string', description: 'For save: env var name that holds tenantId.' },
        clientIdEnv: { type: 'string', description: 'For save: env var name that holds clientId.' },
        clientSecretEnv: { type: 'string', description: 'For save: env var name that holds clientSecret.' },
        credentialExpiresAt: { type: 'string', description: 'For save: ISO date when the client secret expires.' },
        defaultEnvironment: { type: 'boolean', description: 'For save: also make this the default environment.' },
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
      const config = await runtime.cfg()

      if (args.action === 'list') {
        const keys = Object.keys(config.environments)
        if (keys.length === 0) {
          return textOut('还没有登记环境。用 dv_env save 添加一个（url + tenantId + clientId + clientSecret）。')
        }
        const rows = keys.map((key) => {
          const env = config.environments[key]
          return {
            key,
            label: env.label ?? '',
            url: env.url ?? '(missing url)',
            cloud: env.cloud ?? 'public',
            default: config.defaultEnvironment === key ? '是' : '',
            expires: env.credentialExpiresAt ?? '',
          }
        })
        return textOut(`${table(rows, [
          { key: 'key', label: 'key' },
          { key: 'label', label: 'label' },
          { key: 'url', label: 'url' },
          { key: 'cloud', label: 'cloud' },
          { key: 'default', label: '默认' },
          { key: 'expires', label: '凭据到期' },
        ])}\n\n默认环境: ${config.defaultEnvironment || '（未设置）'}`)
      }

      if (args.action === 'show') {
        const { key, env } = await runtime.findEnv(args)
        return textOut(await describeEnv(runtime, config, key, env))
      }

      if (args.action === 'save') {
        if (!args.environment) {
          throw new DvError('save 需要 environment。', { code: 'bad-args', hint: '至少提供 environment 与 url。' })
        }
        const key = String(args.environment).trim().toLowerCase()
        if (!/^[a-z0-9._-]+$/.test(key)) {
          throw new DvError(`环境 key 不能用：${args.environment}`, { code: 'bad-key', hint: '用字母、数字、点、短横线。' })
        }
        const previous = config.environments[key] ?? {}
        const nextEnv = {
          ...previous,
          ...(args.url ? { url: assertUrl(args.url) } : {}),
          ...(args.label ? { label: String(args.label) } : { label: previous.label ?? key }),
          ...(args.cloud ? { cloud: String(args.cloud) } : {}),
          ...(args.tenantId !== undefined ? { tenantId: String(args.tenantId).trim() || undefined } : {}),
          ...(args.clientId !== undefined ? { clientId: String(args.clientId).trim() || undefined } : {}),
          ...(args.tenantIdEnv !== undefined ? { tenantIdEnv: String(args.tenantIdEnv).trim() || undefined } : {}),
          ...(args.clientIdEnv !== undefined ? { clientIdEnv: String(args.clientIdEnv).trim() || undefined } : {}),
          ...(args.clientSecretEnv !== undefined ? { clientSecretEnv: String(args.clientSecretEnv).trim() || undefined } : {}),
          ...(args.credentialExpiresAt !== undefined ? { credentialExpiresAt: normalizeExpiry(args.credentialExpiresAt) } : {}),
        }
        if (!nextEnv.url) {
          throw new DvError('save 需要 url。', { code: 'bad-args', hint: '形如 https://contoso-dev.crm5.dynamics.com。' })
        }
        if (args.cloud && !CLOUD_NAMES.includes(args.cloud)) {
          throw new DvError(`未知云：${args.cloud}`, { code: 'unknown-cloud', hint: `可用：${CLOUD_NAMES.join(' / ')}。` })
        }
        // Saving an environment is a credential-and-address change: the next
        // request will send the stored secret to whatever URL is on the row.
        const sensitive = !config.environments[key]
          || Boolean(args.url)
          || args.tenantId !== undefined
          || args.clientId !== undefined
          || args.clientSecret !== undefined
          || args.clearSecret
        if (sensitive) {
          const confirmed = await runtime.confirm(ctx, exec, {
            header: `保存环境 ${key}`,
            question: `保存环境 ${key}（${nextEnv.url}）？`,
            detail: [
              `环境：${key}`,
              `地址：${nextEnv.url}`,
              `租户：${nextEnv.tenantId ?? '（未设置）'}`,
              `应用 ID：${nextEnv.clientId ?? '（未设置）'}`,
              args.clientSecret ? '凭据：写入 secrets.json（0600）' : args.clearSecret ? '凭据：清除' : '凭据：不改动',
              '',
              '保存后，下一次请求会把凭据发到上面的地址；确认地址与应用属于同一个组织。',
            ].join('\n'),
          })
          if (!confirmed) return textOut('已取消，环境未改动。')
        }
        const saved = await runtime.updateConfig((next) => {
          const freshPrevious = next.environments[key] ?? {}
          next.environments[key] = {
            ...freshPrevious,
            ...nextEnv,
            label: nextEnv.label ?? freshPrevious.label ?? key,
          }
          if (args.defaultEnvironment || !next.defaultEnvironment) next.defaultEnvironment = key
        })
        if (args.clientSecret !== undefined || args.clearSecret) {
          await saveEnvironmentSecrets(runtime.dataDir, key, {
            clientSecret: args.clearSecret ? null : args.clientSecret,
          })
          invalidateToken(runtime, key)
        }
        return textOut(`已保存环境 ${key}。\n${await describeEnv(runtime, saved, key, saved.environments[key])}\n凭据存放：${args.clientSecret ? 'secrets.json（0600）' : '未改动'}`)
      }

      if (args.action === 'remove') {
        if (!args.environment) throw new DvError('remove 需要 environment。', { code: 'bad-args' })
        const key = String(args.environment).trim().toLowerCase()
        if (!config.environments[key]) throw new DvError(`环境 ${key} 不存在。`, { code: 'environment-not-configured' })
        const confirmed = await runtime.confirm(ctx, exec, {
          header: `移除环境 ${key}`,
          question: `从本机环境列表删除 ${key}（${config.environments[key].url}）？不会影响云端组织。`,
          detail: '会一并删除本机保存的凭据，并作废该环境尚未执行的计划；执行中的计划保留，由你到设置页核对。',
        })
        if (!confirmed) return textOut('已取消，环境未改动。')
        await runtime.updateConfig((next) => {
          if (!next.environments[key]) {
            throw new DvError(`环境 ${key} 已不存在。`, { code: 'environment-not-configured' })
          }
          delete next.environments[key]
          if (next.defaultEnvironment === key) next.defaultEnvironment = Object.keys(next.environments)[0] ?? ''
        })
        // Same cleanup the settings page does: a removed environment must not
        // leave its secret behind, nor a pending plan that still names it.
        const cleared = await removeEnvironmentSecrets(runtime.dataDir, key)
        invalidateToken(runtime, key)
        clearMetaCache(key)
        let cancelled = 0
        for (const plan of await listPlans(runtime, { env: key, status: 'pending' })) {
          try {
            await cancelPlan(runtime, plan.id, 'environment removed')
            cancelled += 1
          } catch {
            // An executor claimed it a moment ago; leaving it is safer than
            // overwriting the runner's state.
          }
        }
        return textOut(
          `已移除环境 ${key}。默认环境: ${next.defaultEnvironment || '（未设置）'}`
          + `\n已清除凭据: ${cleared ? '是' : '无'}；已作废待执行计划: ${cancelled}`,
        )
      }

      if (args.action === 'check') {
        const { key, env } = await runtime.findEnv(args)
        const who = await runtime.gateway.request(key, env, {
          path: 'WhoAmI',
          capability: 'data.read',
          tool: 'dv_env',
        })
        const userId = who.data?.UserId
        const orgId = who.data?.OrganizationId
        // WhoAmI is the only call that must succeed: it proves the credential and
        // the URL. Everything below is cosmetic, so a 400/403 there degrades the
        // summary instead of failing the connectivity test.
        //
        // The organization row is read WITHOUT $select on purpose: deployments
        // disagree on which organization columns exist (`version`, `urlname`,
        // `organizationstructure` are all rejected on some), and a missing column
        // fails the whole query (0x80060888). The version comes from the
        // RetrieveVersion function instead.
        const settled = await Promise.allSettled([
          runtime.gateway.request(key, env, {
            path: 'organizations',
            query: { $top: 1 },
            capability: 'data.read',
            tool: 'dv_env',
          }),
          runtime.gateway.request(key, env, {
            path: `systemusers(${userId})`,
            query: { $select: 'fullname,domainname,isdisabled' },
            capability: 'data.read',
            tool: 'dv_env',
          }),
          runtime.gateway.request(key, env, {
            path: `systemusers(${userId})/systemuserroles_association`,
            query: { $select: 'name' },
            capability: 'data.read',
            tool: 'dv_env',
          }),
          runtime.gateway.request(key, env, {
            path: 'RetrieveVersion',
            capability: 'data.read',
            tool: 'dv_env',
          }),
        ])
        const value = (result) => (result.status === 'fulfilled' ? result.value.data : undefined)
        const org = value(settled[0])?.value?.[0]
        const user = value(settled[1])
        const roles = value(settled[2])
        const version = value(settled[3])?.Version
        const roleNames = (roles?.value ?? []).map((role) => role.name).join(', ')
        const failedLabels = ['组织信息', '应用用户', '角色', '版本']
          .filter((_, index) => settled[index].status === 'rejected')
        return textOut(`连接成功：${key}\n${kv({
          组织: org ? org.name : `（未知：组织信息读取失败；组织 id ${orgId}）`,
          版本: version ?? '（未知：RetrieveVersion 失败）',
          应用用户: user ? `${user.fullname ?? ''} <${user.domainname ?? ''}>` : '（未知：应用用户读取失败）',
          用户禁用: user?.isdisabled ?? '（未知）',
          角色: roles === undefined ? '（未知：角色读取失败，不是“没有角色”）' : roleNames || '（无角色）',
        })}${failedLabels.length ? `\n⚠ 部分详情未读到（${failedLabels.join('、')}）：凭据与地址没问题，通常是应用用户缺读取权限；上面的“未知”不是“空”。` : ''}`)
      }

      if (args.action === 'permissions') {
        const { key } = await runtime.findEnv(args)
        const rows = describeMatrix(config.policy, key)
        return textOut(`环境 ${key} 的权限矩阵：\n${table(rows, [
          { key: 'group', label: '分组' },
          { key: 'class', label: '操作类' },
          { key: 'label', label: '含义' },
          { key: 'granted', label: '已开启' },
          { key: 'source', label: '来源' },
        ])}\n\n来源 default 表示内置默认值；override 表示按环境改过。`)
      }

      throw new DvError(`未知 action：${args.action}`, {
        code: 'bad-action',
        hint: `可用：${ACTIONS.join(', ')}。要改权限矩阵，请让用户到该插件的环境配置页自己勾选。`,
      })
    },
  })
}
