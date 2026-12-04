/**
 * `dv_org` — read the organization's identity and a curated slice of settings.
 *
 * Read-only on purpose: org-level switches (search, tracing, file size, update
 * channel) change how every user's environment behaves, and a wrong flip is
 * felt org-wide. The tool therefore reports values; changing them stays a
 * person's job in the maker/admin UI.
 *
 * The row is read whole (no `$select`): deployments differ in which columns
 * exist, and asking for a column the org does not have is the exact class of
 * 400 this project already paid for twice (`version`, `urlname`).
 */
import { DvError } from '../lib/errors.js'
import { json } from '../lib/format.js'
import { textOut } from '../lib/tool-runtime.js'

const ACTIONS = ['show']

/** Settings worth seeing first, in the order an operator usually asks for them. */
const CURATED = [
  ['name', '组织名'],
  ['urlname', '组织唯一名'],
  ['version', '版本'],
  ['organizationstructure', '组织形态'],
  ['plugintracelogsetting', '插件跟踪（0 关/1 仅异常/2 全部）'],
  ['maxuploadfilesize', '附件上限（字节）'],
  ['languagecode', '基础语言'],
  ['basecurrencyid', '基础货币 id'],
  ['fiscalyearstartmonth', '财年开始月'],
  ['inactivitytimeoutinmins', '会话闲置超时（分钟）'],
  ['emailcorrelationenabled', '邮件关联'],
  ['allowusershidingsystemviews', '用户可隐藏系统视图'],
]

const TRACING = { 0: '关闭', 1: '仅异常', 2: '全部' }

export function register(ctx, runtime) {
  return ctx.tools.register({
    name: 'dv_org',
    description:
      'Read organization-level facts: name, urlname, version, plug-in tracing setting, upload limit, base language, '
      + 'and a few org-wide switches. Read-only — changing org settings stays a person\'s job in the admin UI. '
      + 'Needs `data.read`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do (show).' },
        full: { type: 'boolean', description: 'Return the whole organization row instead of the curated slice.' },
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
      const rows = await runtime.gateway.request(key, env, {
        method: 'GET',
        path: 'organizations',
        query: { $top: 1 },
        capability: 'data.read',
        signal,
        tool: 'dv_org',
      })
      const row = rows?.data?.value?.[0]
      if (!row) throw new DvError('读不到组织记录。', { code: 'org-missing', hint: '确认该 URL 指向 Dataverse 组织。' })

      const versionResponse = await runtime.gateway.request(key, env, {
        method: 'GET',
        path: 'RetrieveVersion',
        capability: 'data.read',
        signal,
        tool: 'dv_org',
      })
      const version = versionResponse?.data?.Version

      if (args.full) {
        return textOut(`环境 ${key}（${env.url}）组织整行：\n${json({ ...row, Version: version }, 6000)}`)
      }

      const lines = [`环境 ${key}（${env.url}）`]
      for (const [field, label] of CURATED) {
        let value = field === 'version' ? version : row[field]
        if (value === undefined || value === null) continue
        if (field === 'plugintracelogsetting') value = `${TRACING[value] ?? value}（${value}）`
        if (field === 'organizationstructure') value = value === 0 ? '本地(0)' : '在线(1)'
        lines.push(`${label}：${value}`)
      }
      if (!lines.some((line) => line.startsWith('版本：')) && version) lines.splice(3, 0, `版本：${version}`)
      lines.push('', '只读：组织级开关会改变所有人的环境，请在管理界面确认后再改。')
      return textOut(lines.join('\n'))
    },
  })
}
