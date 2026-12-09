/**
 * Settings page: D365 Agent.
 *
 * One section in the Web UI's Settings page, four tabs:
 *   Environments  register, edit, test and remove environments; secrets are
 *                 write-only (the page learns only that one is configured)
 *   Permissions   the operation-class matrix per environment
 *   Plans         plans the agent prepared; they expire in 10 minutes
 *   Audit         the tail of the local audit log
 *
 * Data comes from the authenticated `/api/d365-agent/*` routes, which read and
 * write the same files the `dv_*` tools use — the page and the agent never
 * disagree about what is configured.
 *
 * Language follows DSH: the `locale` service when it is up, `<html lang>` and
 * the browser language before that. Strings live in DICT below; the section
 * label is a thunk, so the settings nav row re-reads it on every projection.
 */
window.__ModuleLoader__.load({
  id: 'dsh-d365-agent',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const BASE = '/api/d365-agent'
    const WRITE = { 'content-type': 'application/json', 'x-d365-agent-write': '1' }

    // Real DSH alias tokens (ui-theme tokens.css). The hex fallbacks only matter
    // when this page is rendered outside DSH; inside DSH the theme decides, so
    // light and dark both work.
    const T = {
      text: 'var(--dsw-alias-label-primary, #1f2329)',
      muted: 'var(--dsw-alias-label-secondary, #646a73)',
      faint: 'var(--dsw-alias-label-tertiary, #8f959e)',
      border: 'var(--dsw-alias-border-l1, rgba(0, 0, 0, 0.12))',
      surface: 'var(--dsw-alias-bg-base, transparent)',
      raised: 'var(--dsw-alias-bg-base, #ffffff)',
      accent: 'var(--dsw-alias-brand-primary, #3370ff)',
      danger: 'var(--dsw-alias-state-error-primary, #d83931)',
      success: 'var(--dsw-alias-state-success-primary, #2ea121)',
      warn: 'var(--dsw-alias-state-warn-primary, #d46b08)',
    }

    /** ---- Language ------------------------------------------------------- */

    const DICT = {
      en: {
        'section.title': 'D365 Agent',
        'section.desc': 'The only door to environments and permissions: register Dataverse environments, test the connection, grant operation classes per environment. The dv_* tools in chat read and write the same configuration.',
        'tab.env': 'Environments',
        'tab.permissions': 'Permissions',
        'tab.plans': 'Pending plans',
        'tab.audit': 'Audit',
        'tab.skills': 'Skills',
        'skill.desc': 'Skills are Markdown instructions: they compose the dv_* tools and never widen permissions. Toggle them for this machine; built-in skills can be disabled but not removed. Adding a local skill copies the picked .md into the plugin data folder; removing it deletes that copy, never your original file. Changes apply to sessions started after the restart notice below.',
        'skill.head.name': 'Name',
        'skill.head.source': 'Source',
        'skill.head.description': 'Description',
        'skill.head.state': 'State',
        'skill.head.actions': 'Actions',
        'skill.enable': 'Enable',
        'skill.disable': 'Disable',
        'skill.remove': 'Remove',
        'skill.removeConfirm': 'Remove this skill? The plugin deletes its copy in the data directory skills folder. The .md file you originally picked is not touched.',
        'skill.add': 'Add local skill',
        'skill.pick': 'Load local .md…',
        'skill.path': 'Absolute path to a .md file',
        'skill.empty': 'No skills found.',
        'skill.restart': 'Skill changes are saved now; restart DSH so new sessions see them.',
        'skill.loadFailed': 'Could not load skills：{message}。If the Host has not been restarted since the last update, restart DSH and refresh this page.',
        'skill.adding': 'Adding…',
        'skill.source.bundled': 'built-in',
        'skill.source.community': 'community',
        'skill.source.local': 'local',
        'loading': 'Loading…',
        'error.http': 'Request failed (HTTP {status})',
        'error.routeMissing': 'The Host does not know this route yet — it was started before the latest update. Restart DSH, then refresh this page.',
        'form.new': 'Add environment',
        'form.edit': 'Edit environment {key}',
        'field.key': 'key (dev / test / prod)',
        'field.label': 'Display name',
        'field.url': 'Environment URL (without /api/data)',
        'field.cloud': 'Cloud',
        'field.tenantId': 'tenantId (Entra tenant)',
        'field.clientId': 'clientId (app registration / application user)',
        'field.secret': 'Client secret',
        'field.secretExpiry': 'Secret expiry (reminder only, optional)',
        'field.tenantIdEnv': 'tenantIdEnv',
        'field.clientIdEnv': 'clientIdEnv',
        'field.clientSecretEnv': 'clientSecretEnv',
        'secret.configured': 'Configured (source: {source})',
        'secret.notConfigured': 'Not configured',
        'secret.placeholderSaved': 'Saved; leave empty to keep',
        'secret.placeholderNew': 'Enter a value to save into secrets.json',
        'secret.hint': 'The secret is written to secrets.json on this machine (0600); the page never echoes it back.',
        'makeDefault': 'Set as default environment',
        'clearSecret': 'Remove the saved secret',
        'advanced': 'Advanced: use environment variables',
        'save': 'Save',
        'saving': 'Saving…',
        'cancel': 'Cancel',
        'env.empty': 'No environments yet. Use "Add environment" and fill url + tenantId + clientId + client secret.',
        'env.add': 'Add environment',
        'env.secretsFile': 'Secrets file: {path}',
        'env.removeConfirm': 'Remove environment {key} from this machine? The cloud organization is not touched. Its saved credentials and pending plans are cleared.',
        'env.test': 'Test connection',
        'env.testing': 'Testing…',
        'env.edit': 'Edit',
        'env.delete': 'Delete',
        'env.connected': 'Connected: {key}',
        'env.organization': 'Organization: {value}',
        'env.version': 'Version: {value}',
        'env.runningAs': 'Running as: {value}',
        'env.appUser': 'Application user: {value}',
        'env.disabled': ' (disabled)',
        'env.roles': 'Roles: {value}',
        'env.noRoles': '(no roles)',
        'head.key': 'key',
        'head.label': 'Display name',
        'head.url': 'URL',
        'head.cloud': 'Cloud',
        'head.default': 'Default',
        'head.secret': 'Secret',
        'head.expires': 'Expires',
        'head.actions': 'Actions',
        'yes': 'yes',
        'perm.env': 'Environment',
        'perm.empty': 'Register an environment first, then grant operation classes per environment.',
        'perm.desc': 'Permissions apply per environment and save immediately. Reads are on by default, writes off; switches only affect local tools, not cloud roles.',
        'group.data': 'Data',
        'group.metadata': 'Metadata',
        'group.solution': 'Solution',
        'group.security': 'Security',
        'group.message': 'Platform messages',
        'group.automation': 'Automation',
        'group.ext': 'Extensions',
        'group.ops': 'Ops',
        'cap.data.read': 'Read business data',
        'cap.data.write': 'Create, update and upsert records',
        'cap.data.delete': 'Delete records (cascade follows the relationship)',
        'cap.data.access': 'Share, assign and revoke record access',
        'cap.metadata.read': 'Read tables, forms and views',
        'cap.metadata.write': 'Change tables, forms and views',
        'cap.webresource.write': 'Create or change web resources (executable code)',
        'cap.solution.write': 'Solutions, components and publishing (shortest rollback)',
        'cap.security.write': 'Roles, teams and membership (changes the permission boundary)',
        'cap.message.invoke': 'Invoke write-class platform messages',
        'cap.workflow.write': 'Activate or deactivate workflows and business rules',
        'cap.plugin.write': 'Register or change plug-in steps and images',
        'cap.ops.read': 'Read async jobs and diagnostics',
        'cap.ops.write': 'Control jobs (cancel, delete)',
        'cap.role.admin': 'Read role membership and privilege details',
        'plans.head.plan': 'Plan',
        'plans.head.kind': 'Kind',
        'plans.head.env': 'Environment',
        'plans.head.summary': 'Summary',
        'plans.head.created': 'Created',
        'plans.head.expires': 'Expires',
        'plans.head.actions': 'Actions',
        'plans.head.time': 'Time',
        'plans.kind.batch-write': 'Batch write',
        'plans.kind.write': 'Single write',
        'plans.kind.full-list-delete': 'Filtered delete',
        'plans.kind.metadata': 'Metadata change',
        'plans.kind.wd': 'Web resource',
        'plans.detail.env': 'Environment',
        'plans.detail.kind': 'Kind',
        'plans.detail.created': 'Created',
        'plans.detail.expires': 'Expires',
        'plans.detail.label': 'Label',
        'plans.detail.hash': 'Payload hash',
        'plans.detail.changes': 'What it would write',
        'plans.detail.result': 'Result',
        'plans.detail.notRun': 'Not executed yet.',
        'plans.detail.raw': 'Raw JSON',
        'plans.mix': '{creates} created · {updates} updated',
        'plans.filter': 'filter {filter} · cap {cap} · {total} matched',
        'plans.ops': '{n} operation(s)',
        'plans.bytes': '{name} · {bytes} bytes',
        'plans.noSummary': '—',
        'plans.desc': 'Plans are produced by the write tools in chat; each runs once, is bound to its environment, and expires after 10 minutes. A plan that is running or whose result is unknown needs a human check: verify in the environment, then mark it checked. Executing happens in chat — this page only inspects, cancels, and records checks.',
        'plans.empty': 'No pending plans. Plans appear when a write is drafted; they stay valid for 10 minutes.',
        'plans.cancel': 'Cancel',
        'plans.cancelConfirm': 'Cancel plan {id}? Nothing has been written yet.',
        'plans.head.status': 'Status',
        'plans.status.pending': 'Pending',
        'plans.status.executing': 'Running',
        'plans.status.executed': 'Executed',
        'plans.status.partial': 'Partially executed',
        'plans.status.failed': 'Failed',
        'plans.status.aborted': 'Aborted',
        'plans.status.cancelled': 'Cancelled',
        'plans.status.unknown': 'Unknown',
        'plans.status.resolved': 'Checked',
        'plans.view': 'View',
        'plans.viewTitle': 'Plan {id}',
        'plans.viewClose': 'Close',
        'plans.viewTruncated': 'Showing the first {shown} of {total}; the rest stays in the plan file.',
        'plans.resolve': 'Mark checked',
        'plans.resolveNote': 'What did you verify? (recorded in the plan and the audit log)',
        'audit.desc': 'Audit is local only: who, which environment, which operation class, and the outcome. An administrator can change the cloud without this machine, so it is a trail, not a boundary.',
        'audit.empty': 'No audit entries yet. Every Dataverse request and configuration change appends one line.',
      },
      zh: {
        'section.title': 'D365 Agent',
        'section.desc': '环境与权限的唯一入口：登记 Dataverse 环境、测试连接、按环境勾选操作类。对话里的 dv_* 工具读写同一份配置。',
        'tab.env': '环境',
        'tab.permissions': '权限',
        'tab.plans': '待执行计划',
        'tab.audit': '审计',
        'tab.skills': '技能',
        'skill.desc': '技能是 Markdown 说明书：只组合已有的 dv_* 工具，不能扩大权限。启停只影响本机新开的会话；内置技能可以停用、不能移除。添加本地技能会把选中的 .md 复制到插件数据目录；移除删的是这份复制，你选择的原文件不受影响。修改保存后按下方提示重启 DSH。',
        'skill.head.name': '名称',
        'skill.head.source': '来源',
        'skill.head.description': '说明',
        'skill.head.state': '状态',
        'skill.head.actions': '操作',
        'skill.enable': '启用',
        'skill.disable': '停用',
        'skill.remove': '移除',
        'skill.removeConfirm': '移除这个技能？插件会删掉数据目录 skills 文件夹里的那份复制；你当初选择的 .md 原文件不会被改动。',
        'skill.add': '添加本地技能',
        'skill.pick': '加载本地 md…',
        'skill.path': '本机 .md 文件的绝对路径',
        'skill.empty': '还没有技能。',
        'skill.restart': '技能设置已保存；重启 DSH 后新会话生效。',
        'skill.loadFailed': '加载技能失败：{message}。如果上次改动后还没重启 DSH，请先重启再刷新本页。',
        'skill.adding': '添加中…',
        'skill.source.bundled': '内置',
        'skill.source.community': '社区',
        'skill.source.local': '本地',
        'loading': '加载中…',
        'error.http': '请求失败（HTTP {status}）',
        'error.routeMissing': '宿主还不认识这个接口（通常是上次改动后没重启）。重启 DSH 后再刷新本页。',
        'form.new': '新增环境',
        'form.edit': '编辑环境 {key}',
        'field.key': 'key（dev / test / prod）',
        'field.label': '显示名',
        'field.url': '环境地址（不带 /api/data）',
        'field.cloud': '云',
        'field.tenantId': 'tenantId（Entra 租户）',
        'field.clientId': 'clientId（应用注册 / 应用用户）',
        'field.secret': '客户端密钥',
        'field.secretExpiry': '密钥到期日（提醒用，可不填）',
        'field.tenantIdEnv': 'tenantIdEnv',
        'field.clientIdEnv': 'clientIdEnv',
        'field.clientSecretEnv': 'clientSecretEnv',
        'secret.configured': '已配置（来源：{source}）',
        'secret.notConfigured': '未配置',
        'secret.placeholderSaved': '已保存，留空则不修改',
        'secret.placeholderNew': '输入后保存到 secrets.json',
        'secret.hint': '密钥只写入本机 secrets.json（0600），页面不再回显。',
        'makeDefault': '设为默认环境',
        'clearSecret': '删除已保存的密钥',
        'advanced': '高级：改用环境变量',
        'save': '保存',
        'saving': '保存中…',
        'cancel': '取消',
        'env.empty': '还没有登记环境。点「新增环境」填 url + tenantId + clientId + 客户端密钥。',
        'env.add': '新增环境',
        'env.secretsFile': '凭据文件：{path}',
        'env.removeConfirm': '从本机删除环境 {key}？不会影响云端组织；该环境保存的凭据与待执行计划会一并清除。',
        'env.test': '测试连接',
        'env.testing': '测试中…',
        'env.edit': '编辑',
        'env.delete': '删除',
        'env.connected': '连接成功：{key}',
        'env.organization': '组织：{value}',
        'env.version': '版本：{value}',
        'env.runningAs': '运行身份：{value}',
        'env.appUser': '应用用户：{value}',
        'env.disabled': '（已禁用）',
        'env.roles': '角色：{value}',
        'env.noRoles': '（无角色）',
        'head.key': 'key',
        'head.label': '显示名',
        'head.url': '地址',
        'head.cloud': '云',
        'head.default': '默认',
        'head.secret': '密钥',
        'head.expires': '到期',
        'head.actions': '操作',
        'yes': '是',
        'perm.env': '环境',
        'perm.empty': '先登记环境，再按环境勾选操作类。',
        'perm.desc': '权限按环境生效、立即保存。读类默认开启，写类默认关闭；关闭只影响本机工具，不改变云端角色。',
        'group.data': '数据',
        'group.metadata': '元数据',
        'group.solution': '解决方案',
        'group.security': '安全',
        'group.message': '平台消息',
        'group.automation': '自动化',
        'group.ext': '扩展',
        'group.ops': '运维',
        'cap.data.read': '读取业务数据',
        'cap.data.write': '新增、修改、Upsert 记录',
        'cap.data.delete': '删除记录（级联按关系设置）',
        'cap.data.access': '分享、分配、收回记录访问',
        'cap.metadata.read': '查看表结构、窗体、视图',
        'cap.metadata.write': '修改表结构、窗体、视图',
        'cap.webresource.write': '新增或修改 Web 资源（可执行代码）',
        'cap.solution.write': '解决方案、组件与发布（回退路径最短）',
        'cap.security.write': '角色、团队与成员（影响权限边界）',
        'cap.message.invoke': '调用写类平台消息',
        'cap.workflow.write': '激活、停用工作流与业务规则',
        'cap.plugin.write': '注册、修改插件步骤与映像',
        'cap.ops.read': '查看异步作业与诊断',
        'cap.ops.write': '作业控制（取消、删除）',
        'cap.role.admin': '查看角色成员与权限明细',
        'plans.head.plan': '计划',
        'plans.head.kind': '类型',
        'plans.head.env': '环境',
        'plans.head.summary': '内容',
        'plans.head.created': '创建',
        'plans.head.expires': '过期',
        'plans.head.actions': '操作',
        'plans.head.time': '时间',
        'plans.kind.batch-write': '批量写入',
        'plans.kind.write': '单条写入',
        'plans.kind.full-list-delete': '按筛选删除',
        'plans.kind.metadata': '元数据变更',
        'plans.kind.wd': 'Web 资源',
        'plans.detail.env': '环境',
        'plans.detail.kind': '类型',
        'plans.detail.created': '创建',
        'plans.detail.expires': '过期',
        'plans.detail.label': '标签',
        'plans.detail.hash': '内容哈希',
        'plans.detail.changes': '将要写入的内容',
        'plans.detail.result': '执行结果',
        'plans.detail.notRun': '尚未执行。',
        'plans.detail.raw': '原始 JSON',
        'plans.mix': '新建 {creates} 条 · 更新 {updates} 条',
        'plans.filter': '筛选 {filter} · 上限 {cap} 条 · 命中 {total} 条',
        'plans.ops': '{n} 个操作',
        'plans.bytes': '{name} · {bytes} 字节',
        'plans.noSummary': '—',
        'plans.desc': '计划由对话里的写工具生成，只能执行一次、绑定环境并在 10 分钟后过期。执行中或结果未知的计划需要人工核对：到环境里确认实际结果，再标记已核对。执行只能在对话里完成；这里只查看、作废和记录核对，不做执行。',
        'plans.empty': '没有待执行的计划。写下操作时才会生成计划，10 分钟内有效。',
        'plans.cancel': '作废',
        'plans.cancelConfirm': '作废计划 {id}？还没有写入任何内容。',
        'plans.head.status': '状态',
        'plans.status.pending': '待执行',
        'plans.status.executing': '执行中',
        'plans.status.executed': '已执行',
        'plans.status.partial': '部分执行',
        'plans.status.failed': '已失败',
        'plans.status.aborted': '已中止',
        'plans.status.cancelled': '已作废',
        'plans.status.unknown': '结果未知',
        'plans.status.resolved': '已核对',
        'plans.view': '查看',
        'plans.viewTitle': '计划 {id}',
        'plans.viewClose': '关闭',
        'plans.viewTruncated': '只显示前 {shown} 条（共 {total} 条），其余仍在计划文件里。',
        'plans.resolve': '标记已核对',
        'plans.resolveNote': '你核对到的结果（会记入计划和审计）',
        'audit.desc': '审计只记本机：谁、哪个环境、哪类操作、结果。管理员能绕过本机策略直接改云端，所以它是留痕工具，不是安全边界。',
        'audit.empty': '还没有审计记录。每次 Dataverse 请求与配置变更都会记一行。',
      },
    }

    /** Operation classes come back from the Host with Chinese labels; the page
     *  re-labels them from `cap.*`, and falls back to the Host copy. */
    const CAP_IDS = [
      'data.read', 'data.write', 'data.delete', 'data.access',
      'metadata.read', 'metadata.write', 'webresource.write',
      'solution.write', 'security.write', 'message.invoke',
      'ops.read', 'ops.write',
    ]
    const GROUP_IDS = ['data', 'metadata', 'solution', 'security', 'message', 'automation', 'ext', 'ops']

    let activeLocale = 'en'
    let localeService = null
    const localeListeners = new Set()

    function localeFrom(id) {
      return String(id ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en'
    }

    function activeIdOf(locale) {
      try {
        const snapshot = locale?.getLocale?.() ?? locale?.getSnapshot?.()
        return snapshot?.active
      } catch {
        return undefined
      }
    }

    /** `<html lang>` is set by the settings shell before any plugin renders. */
    function documentLocale() {
      try {
        const lang = String(document?.documentElement?.lang ?? '').trim()
        if (lang) return localeFrom(lang)
        const browser = String(navigator?.language ?? '').trim()
        if (browser) return localeFrom(browser)
      } catch {
        // Non-browser harness: keep the stored value.
      }
      return activeLocale
    }

    activeLocale = documentLocale()

    function notifyLocale() {
      for (const listener of [...localeListeners]) {
        try {
          listener()
        } catch {
          // One crashed panel must not stop the others.
        }
      }
    }

    /** Read the live locale on every call: the page must follow DSH. */
    function currentLocale() {
      const live = activeIdOf(localeService)
      if (live) return localeFrom(live)
      return documentLocale()
    }

    function t(key, params) {
      const dict = DICT[currentLocale()] ?? DICT.en
      const text = dict[key] ?? DICT.en[key] ?? key
      if (!params) return text
      return String(text).replace(/\{(\w+)\}/g, (match, name) => (params[name] ?? match))
    }

    /** Re-render a panel when the locale service arrives or the language flips. */
    function useLocaleRevision() {
      const [, setRevision] = useState(0)
      useEffect(() => {
        const listener = () => setRevision((value) => value + 1)
        localeListeners.add(listener)
        return () => {
          localeListeners.delete(listener)
        }
      }, [])
    }

    /** ---- Plumbing ------------------------------------------------------- */

    async function api(method, path, body) {
      const response = await fetch(`${BASE}${path}`, {
        method,
        headers: method === 'GET' ? {} : WRITE,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        const fallback = response.status === 400 || response.status === 404
          ? `${t('error.http', { status: response.status })} ${t('error.routeMissing')}`
          : t('error.http', { status: response.status })
        const message = data.error ?? fallback
        throw new Error(data.hint ? `${message} ${data.hint}` : message)
      }
      return data
    }

    /** Status tint for the plans table. Colour never carries the meaning alone. */
    const TONE = {
      neutral: { background: 'rgba(0,0,0,0.05)', color: T.muted },
      accent: { background: 'rgba(51,112,255,0.10)', color: T.accent },
      success: { background: 'rgba(46,161,33,0.12)', color: T.success },
      warn: { background: 'rgba(212,107,8,0.14)', color: T.warn },
      danger: { background: 'rgba(216,57,49,0.10)', color: T.danger },
    }

    const S = {
      page: { display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '13px', color: T.text, padding: '4px 0' },
      desc: { color: T.muted, lineHeight: 1.6, margin: 0 },
      banner: {
        border: `1px solid ${T.border}`, borderRadius: '8px', padding: '8px 12px',
        background: 'var(--dsw-alias-bg-base, rgba(0,0,0,0.03))', color: T.danger, whiteSpace: 'pre-wrap',
      },
      tabs: { display: 'flex', gap: '4px', borderBottom: `1px solid ${T.border}`, flexWrap: 'wrap' },
      tab: (active) => ({
        padding: '6px 12px', cursor: 'pointer', border: 'none', background: 'none',
        color: active ? T.accent : T.muted, borderBottom: active ? `2px solid ${T.accent}` : '2px solid transparent',
        fontSize: '13px', fontWeight: active ? 600 : 400,
      }),
      table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
      tableWrap: { overflowX: 'auto' },
      th: { textAlign: 'left', padding: '6px 8px', color: T.muted, fontWeight: 500, borderBottom: `1px solid ${T.border}`, whiteSpace: 'nowrap' },
      td: { padding: '6px 8px', borderBottom: `1px solid ${T.border}`, verticalAlign: 'middle' },
      tdUrl: { maxWidth: '320px', wordBreak: 'break-all' },
      tdAction: { padding: '4px 8px', borderBottom: `1px solid ${T.border}`, verticalAlign: 'middle', whiteSpace: 'nowrap', textAlign: 'right', width: '1%' },
      iconBtn: (kind) => ({
        padding: '2px 7px', borderRadius: '6px', cursor: 'pointer', fontSize: '14px', lineHeight: 1.3,
        border: kind === 'primary' ? 'none' : `1px solid ${T.border}`,
        background: 'transparent', color: kind === 'danger' ? T.danger : T.text, whiteSpace: 'nowrap',
      }),
      input: {
        boxSizing: 'border-box', width: '100%', padding: '5px 8px', borderRadius: '6px',
        border: `1px solid ${T.border}`, background: 'var(--dsw-alias-bg-base, transparent)',
        color: T.text, fontSize: '13px',
      },
      btn: (kind) => ({
        padding: '4px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '12px',
        border: kind === 'primary' ? 'none' : `1px solid ${T.border}`,
        background: kind === 'primary' ? T.accent : 'transparent',
        color: kind === 'primary' ? '#fff' : kind === 'danger' ? T.danger : kind === 'accent' ? T.accent : T.text,
        // A button is a single label: never let the panel width wrap it.
        whiteSpace: 'nowrap', flexShrink: 0,
      }),
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '8px 12px' },
      label: { display: 'flex', flexDirection: 'column', gap: '3px', color: T.muted, fontSize: '12px' },
      hint: { color: T.faint, fontSize: '12px' },
      pre: { margin: 0, fontFamily: 'monospace', fontSize: '12px', whiteSpace: 'pre-wrap', color: T.muted, maxHeight: '380px', overflow: 'auto' },
      card: { border: `1px solid ${T.border}`, borderRadius: '8px', padding: '10px 12px', background: 'var(--dsw-alias-bg-base, transparent)' },
      cardHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' },
      planTable: { width: '100%', borderCollapse: 'collapse', fontSize: '13px', minWidth: '600px', tableLayout: 'fixed' },
      planId: { fontFamily: 'monospace', fontSize: '12px', whiteSpace: 'nowrap' },
      planKind: { color: T.muted, fontSize: '12px', whiteSpace: 'nowrap' },
      summaryCell: { maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      timeLine: { whiteSpace: 'nowrap', fontSize: '12px', fontVariantNumeric: 'tabular-nums' },
      iconSquare: (kind) => ({
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '26px', height: '26px', padding: 0, borderRadius: '6px', cursor: 'pointer',
        border: `1px solid ${T.border}`, background: 'transparent',
        color: kind === 'danger' ? T.danger : kind === 'accent' ? T.accent : T.muted, flexShrink: 0,
      }),
      actions: { display: 'flex', gap: '6px', justifyContent: 'flex-end', flexWrap: 'nowrap' },
      badge: (tone) => ({
        display: 'inline-block', padding: '0 8px', borderRadius: '999px', fontSize: '12px',
        lineHeight: '20px', whiteSpace: 'nowrap', ...(TONE[tone] ?? TONE.neutral),
      }),
      metaGrid: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px 18px', marginTop: '12px' },
      metaLabel: { color: T.faint, fontSize: '11px' },
      metaValue: { fontSize: '12px', wordBreak: 'break-word' },
      block: { marginTop: '10px' },
      raw: {
        margin: '6px 0 0', maxHeight: '320px', overflow: 'auto', fontSize: '12px', whiteSpace: 'pre-wrap',
        background: 'rgba(0,0,0,0.025)', padding: '8px', borderRadius: '6px',
      },
      details: { marginTop: '10px' },
      summaryToggle: { cursor: 'pointer', color: T.muted, fontSize: '12px', userSelect: 'none' },
    }

    function Banner({ error }) {
      if (!error) return null
      return h('div', { style: S.banner }, error)
    }

    function Field({ label, children, hint }) {
      return h('label', { style: S.label }, label, children, hint ? h('span', { style: S.hint }, hint) : null)
    }

    function TextInput(props) {
      return h('input', { ...props, style: S.input })
    }

    function Select({ value, onChange, options }) {
      return h('select', { value, onChange, style: S.input },
        options.map((option) => h('option', { key: option.value, value: option.value }, option.label)))
    }

    function Table({ head, children }) {
      return h('div', { style: S.tableWrap },
        h('table', { style: S.table },
          h('thead', null, h('tr', null, head.map((cell) => h('th', { key: cell, style: S.th }, cell)))),
          h('tbody', null, children)))
    }

    function groupLabel(name) {
      const index = GROUP_IDS.findIndex((id) => name === DICT.en[`group.${id}`] || name === DICT.zh[`group.${id}`])
      return index === -1 ? name : t(`group.${GROUP_IDS[index]}`)
    }

    function capLabel(item) {
      const key = `cap.${item.id}`
      return DICT.en[key] || DICT.zh[key] ? t(key) : item.label
    }

    /** ---- Environments ---------------------------------------------------- */

    function EnvironmentForm({ config, initial, onDone, onError }) {
      useLocaleRevision()
      const [form, setForm] = useState(() => ({
        key: initial?.key ?? '',
        label: initial?.label ?? '',
        url: initial?.url ?? '',
        cloud: initial?.cloud ?? 'public',
        tenantId: initial?.tenantId ?? '',
        clientId: initial?.clientId ?? '',
        tenantIdEnv: initial?.tenantIdEnv ?? '',
        clientIdEnv: initial?.clientIdEnv ?? '',
        clientSecretEnv: initial?.clientSecretEnv ?? '',
        credentialExpiresAt: initial?.credentialExpiresAt ? String(initial.credentialExpiresAt).slice(0, 10) : '',
      }))
      const [secret, setSecret] = useState('')
      const [clearSecret, setClearSecret] = useState(false)
      const [makeDefault, setMakeDefault] = useState(false)
      const [busy, setBusy] = useState(false)
      const editing = Boolean(initial)

      const set = (patch) => setForm((previous) => ({ ...previous, ...patch }))

      const submit = async () => {
        setBusy(true)
        onError(null)
        try {
          const body = {
            action: 'save',
            environment: { ...form, key: form.key.trim() },
            defaultEnvironment: makeDefault,
            clearSecret,
          }
          if (secret !== '') body.clientSecret = secret
          const data = await api('POST', '/config', body)
          onDone(data.config)
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy(false)
        }
      }

      const secretHint = initial?.secretConfigured
        ? t('secret.configured', { source: initial.secretSource })
        : t('secret.notConfigured')
      const secretPlaceholder = initial?.secretConfigured
        ? t('secret.placeholderSaved')
        : t('secret.placeholderNew')

      return h('div', { style: { ...S.card, display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('div', { style: { fontWeight: 600 } }, editing ? t('form.edit', { key: initial.key }) : t('form.new')),
        h('div', { style: S.grid },
          h(Field, { label: t('field.key') },
            h(TextInput, { value: form.key, disabled: editing, placeholder: 'dev', onChange: (e) => set({ key: e.target.value }) })),
          h(Field, { label: t('field.label') },
            h(TextInput, { value: form.label, placeholder: currentLocale() === 'zh' ? '开发环境' : 'Development', onChange: (e) => set({ label: e.target.value }) })),
          h(Field, { label: t('field.url') },
            h(TextInput, { value: form.url, placeholder: 'https://contoso-dev.crm5.dynamics.com', onChange: (e) => set({ url: e.target.value }) })),
          h(Field, { label: t('field.cloud') },
            h(Select, {
              value: form.cloud,
              onChange: (e) => set({ cloud: e.target.value }),
              options: (config?.clouds ?? ['public']).map((cloud) => ({ value: cloud, label: cloud })),
            })),
          h(Field, { label: t('field.tenantId') },
            h(TextInput, { value: form.tenantId, placeholder: 'contoso.onmicrosoft.com 的 GUID', onChange: (e) => set({ tenantId: e.target.value }) })),
          h(Field, { label: t('field.clientId') },
            h(TextInput, { value: form.clientId, placeholder: '00000000-0000-0000-0000-000000000000', onChange: (e) => set({ clientId: e.target.value }) })),
          h(Field, { label: t('field.secret'), hint: secretHint },
            h(TextInput, { type: 'password', value: secret, placeholder: secretPlaceholder, onChange: (e) => setSecret(e.target.value) })),
          h(Field, { label: t('field.secretExpiry') },
            h(TextInput, { value: form.credentialExpiresAt, placeholder: '2027-01-31', onChange: (e) => set({ credentialExpiresAt: e.target.value }) })),
        ),
        h('div', { style: S.row },
          h('label', { style: { ...S.row, gap: '6px', cursor: 'pointer', color: T.muted } },
            h('input', { type: 'checkbox', checked: makeDefault, onChange: (e) => setMakeDefault(e.target.checked) }),
            t('makeDefault')),
          initial?.secretConfigured
            ? h('label', { style: { ...S.row, gap: '6px', cursor: 'pointer', color: T.muted } },
              h('input', { type: 'checkbox', checked: clearSecret, onChange: (e) => setClearSecret(e.target.checked) }),
              t('clearSecret'))
            : null),
        h('details', null,
          h('summary', { style: S.hint }, t('advanced')),
          h('div', { style: S.grid },
            h(Field, { label: t('field.tenantIdEnv') }, h(TextInput, { value: form.tenantIdEnv, placeholder: 'CONTOSO_TENANT_ID', onChange: (e) => set({ tenantIdEnv: e.target.value }) })),
            h(Field, { label: t('field.clientIdEnv') }, h(TextInput, { value: form.clientIdEnv, placeholder: 'CONTOSO_CLIENT_ID', onChange: (e) => set({ clientIdEnv: e.target.value }) })),
            h(Field, { label: t('field.clientSecretEnv') }, h(TextInput, { value: form.clientSecretEnv, placeholder: 'CONTOSO_CLIENT_SECRET', onChange: (e) => set({ clientSecretEnv: e.target.value }) })))),
        h('div', { style: S.row },
          h('button', { style: S.btn('primary'), onClick: busy ? undefined : submit, disabled: busy }, busy ? t('saving') : t('save')),
          h('button', { style: S.btn(), onClick: () => onDone(null) }, t('cancel')),
          h('span', { style: S.hint }, t('secret.hint'))))
    }

    function EnvironmentsPane({ config, reload, onError }) {
      useLocaleRevision()
      const [editing, setEditing] = useState(null) // null | { mode: 'new' } | { mode: 'edit', key }
      const [testing, setTesting] = useState('')
      const [identity, setIdentity] = useState(null)
      const envs = config?.environments ?? []

      const runCheck = async (key) => {
        setTesting(key)
        onError(null)
        setIdentity(null)
        try {
          const data = await api('POST', '/check', { environment: key })
          setIdentity({ key, ...data.identity })
        } catch (error) {
          onError(error.message)
        } finally {
          setTesting('')
        }
      }

      const remove = async (key) => {
        if (!window.confirm(t('env.removeConfirm', { key }))) return
        try {
          const data = await api('POST', '/config', { action: 'remove', environment: key })
          reload(data.config)
        } catch (error) {
          onError(error.message)
        }
      }

      const saved = (next) => {
        setEditing(null)
        if (next) reload(next)
        else reload()
      }

      const envRows = envs.map((env) => {
        const secretCell = env.secretConfigured
          ? h('span', null, t('secret.configured', { source: env.secretSource }))
          : h('span', { style: { color: T.danger } }, t('secret.notConfigured'))
        const actions = h('div', { style: { display: 'flex', gap: '4px', justifyContent: 'flex-end' } },
          h('button', {
            style: S.iconBtn(),
            title: t('env.edit'),
            'aria-label': t('env.edit'),
            onClick: () => setEditing({ mode: 'edit', key: env.key }),
          }, '✎'),
          h('button', {
            style: S.iconBtn(),
            title: testing === env.key ? t('env.testing') : t('env.test'),
            'aria-label': t('env.test'),
            disabled: testing === env.key,
            onClick: () => runCheck(env.key),
          }, testing === env.key ? '…' : '⟳'),
          h('button', {
            style: S.iconBtn('danger'),
            title: t('env.delete'),
            'aria-label': t('env.delete'),
            onClick: () => remove(env.key),
          }, '✕'))
        return h('tr', { key: env.key },
          h('td', { style: S.td }, h('strong', null, env.key)),
          h('td', { style: S.td }, env.label),
          h('td', { style: { ...S.td, ...S.tdUrl } }, env.url),
          h('td', { style: S.td }, env.cloud),
          h('td', { style: S.td }, env.default ? t('yes') : ''),
          h('td', { style: S.td }, secretCell),
          h('td', { style: S.td }, env.credentialExpiresAt ? String(env.credentialExpiresAt).slice(0, 10) : ''),
          h('td', { style: S.tdAction }, actions))
      })

      const table = envs.length === 0
        ? h('div', { style: S.hint }, t('env.empty'))
        : h(Table, { head: [t('head.key'), t('head.label'), t('head.url'), t('head.cloud'), t('head.default'), t('head.secret'), t('head.expires'), t('head.actions')] }, envRows)

      const identityCard = identity
        ? h('div', { style: S.card },
          h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, t('env.connected', { key: identity.key })),
          h('div', { style: { ...S.grid, color: T.muted } },
            h('div', null, t('env.organization', { value: identity.organization })),
            h('div', null, t('env.version', { value: identity.version })),
            h('div', null, t('env.runningAs', { value: `${identity.fullname} <${identity.domainname}>` })),
            h('div', null, t('env.appUser', { value: `${identity.applicationUser}${identity.disabled ? t('env.disabled') : ''}` })),
            h('div', null, t('env.roles', { value: identity.roles.length ? identity.roles.join(currentLocale() === 'zh' ? '、' : ', ') : t('env.noRoles') }))))
        : null

      const form = editing
        ? h(EnvironmentForm, {
          config,
          initial: editing.mode === 'edit' ? envs.find((env) => env.key === editing.key) : null,
          onDone: saved,
          onError,
        })
        : null

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        table,
        h('div', { style: S.row },
          h('button', { style: S.btn('primary'), onClick: () => setEditing({ mode: 'new' }) }, t('env.add')),
          config?.secretsFile ? h('span', { style: S.hint }, t('env.secretsFile', { path: config.secretsFile })) : null),
        identityCard,
        form)
    }

    /** ---- Permissions ----------------------------------------------------- */

    function PermissionsPane({ config, reload, onError }) {
      useLocaleRevision()
      const envs = config?.environments ?? []
      const capabilities = config?.capabilities ?? []
      const [key, setKey] = useState(() => config?.defaultEnvironment || envs[0]?.key || '')
      const current = envs.find((env) => env.key === key)
      const [busy, setBusy] = useState('')

      useEffect(() => {
        if (!envs.some((env) => env.key === key)) {
          setKey(config?.defaultEnvironment || envs[0]?.key || '')
        }
      }, [config?.defaultEnvironment, envs.length, key])

      const effective = (id) => {
        if (!current) return false
        const value = current.capabilities?.[id]
        return value === undefined ? capabilities.find((item) => item.id === id)?.defaultOn === true : value
      }

      const toggle = async (item) => {
        if (!current) return
        setBusy(item.id)
        onError(null)
        try {
          const data = await api('POST', '/config', {
            action: 'set-permission', environment: key, capability: item.id, enabled: !effective(item.id),
          })
          reload(data.config)
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy('')
        }
      }

      if (envs.length === 0) {
        return h('div', { style: S.hint }, t('perm.empty'))
      }

      const groups = []
      for (const item of capabilities) {
        const group = groups.find((entry) => entry.name === item.group)
        if (group) group.items.push(item)
        else groups.push({ name: item.group, items: [item] })
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { style: S.row },
          h('span', { style: { color: T.muted } }, t('perm.env')),
          h('select', { style: { ...S.input, width: '220px' }, value: key, onChange: (e) => setKey(e.target.value) },
            envs.map((env) => h('option', { key: env.key, value: env.key }, `${env.key}（${env.label}）`)))),
        h('p', { style: S.desc }, t('perm.desc')),
        groups.map((group) => h('div', { key: group.name, style: S.card },
          h('div', { style: { fontWeight: 600, marginBottom: '6px' } }, groupLabel(group.name)),
          group.items.map((item) => h('label', { key: item.id, style: { ...S.row, padding: '3px 0', cursor: 'pointer' } },
            h('input', {
              type: 'checkbox',
              checked: effective(item.id),
              disabled: busy === item.id,
              onChange: () => toggle(item),
            }),
            h('span', null, capLabel(item)),
            h('span', { style: S.hint }, item.id))))))
    }

    /** ---- Skills ---------------------------------------------------------- */

    function SkillPane() {
      useLocaleRevision()
      const [skills, setSkills] = useState(null)
      const [note, setNote] = useState(null)
      const [busy, setBusy] = useState('')
      const fileRef = useRef(null)

      const load = useCallback(async () => {
        try {
          const data = await api('GET', '/skills')
          setSkills(data.skills)
          setNote(null)
        } catch (error) {
          // A 400 here usually means the Host has not been restarted with the
          // skills route yet; say that instead of a bare HTTP code.
          setSkills([])
          setNote(t('skill.loadFailed', { message: error.message }))
        }
      }, [])

      useEffect(() => { load() }, [load])

      const toggle = async (skill) => {
        setBusy(skill.id)
        setNote(null)
        try {
          const data = await api('POST', '/skills', { action: 'toggle', id: skill.id, enabled: !skill.enabled })
          setSkills(data.skills)
        } catch (error) {
          setNote(error.message)
        } finally {
          setBusy('')
        }
      }

      const onPick = async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        setBusy('upload')
        setNote(null)
        try {
          const content = await file.text()
          const data = await api('POST', '/skills', { action: 'upload', name: file.name, content })
          setSkills(data.skills)
        } catch (error) {
          setNote(error.message)
        } finally {
          setBusy('')
        }
      }

      const remove = async (skill) => {
        if (!window.confirm(t('skill.removeConfirm'))) return
        setBusy(skill.id)
        setNote(null)
        try {
          const data = await api('POST', '/skills', { action: 'remove', path: skill.path })
          setSkills(data.skills)
        } catch (error) {
          setNote(error.message)
        } finally {
          setBusy('')
        }
      }

      if (!skills) return h('div', { style: S.hint }, t('loading'))
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('p', { style: S.desc }, t('skill.desc')),
        note ? h('p', { style: { ...S.hint, color: T.danger } }, note) : null,
        h('div', { style: S.row },
          h('input', {
            ref: fileRef,
            type: 'file',
            accept: '.md,text/markdown',
            style: { display: 'none' },
            onChange: onPick,
          }),
          h('button', {
            style: S.btn('primary'),
            onClick: () => fileRef.current?.click(),
            disabled: busy === 'upload',
          }, busy === 'upload' ? t('skill.adding') : t('skill.pick'))),
        skills.length === 0
          ? h('div', { style: S.hint }, t('skill.empty'))
          : h(Table, { head: [t('skill.head.name'), t('skill.head.source'), t('skill.head.description'), t('skill.head.state'), t('skill.head.actions')] },
            skills.map((skill) => h('tr', { key: skill.id },
              h('td', { style: S.td }, h('code', null, skill.name)),
              h('td', { style: S.td }, t(`skill.source.${skill.source ?? 'local'}`)),
              h('td', { style: S.td }, skill.description),
              h('td', { style: S.td }, skill.enabled ? '✓' : '—'),
              h('td', { style: S.tdAction },
                h('div', { style: { display: 'flex', gap: '4px', justifyContent: 'flex-end' } },
                  h('button', {
                    style: S.iconBtn(),
                    title: skill.enabled ? t('skill.disable') : t('skill.enable'),
                    'aria-label': skill.enabled ? t('skill.disable') : t('skill.enable'),
                    onClick: () => toggle(skill),
                    disabled: busy === skill.id,
                  }, skill.enabled ? '⏸' : '▶'),
                  skill.source === 'local' && skill.path
                    ? h('button', {
                      style: S.iconBtn('danger'),
                      title: t('skill.remove'),
                      'aria-label': t('skill.remove'),
                      onClick: () => remove(skill),
                      disabled: busy === skill.id,
                    }, '✕')
                    : null))))),
        h('p', { style: S.hint }, t('skill.restart')))
    }

    /** ---- Plans ----------------------------------------------------------- */

    const PLAN_TONE = {
      pending: 'neutral',
      executing: 'accent',
      executed: 'success',
      partial: 'warn',
      failed: 'danger',
      aborted: 'neutral',
      cancelled: 'neutral',
      unknown: 'danger',
      resolved: 'success',
    }

    /** The id is 20 random chars: show a prefix, keep the full one in `title`. */
    function planShortId(id) {
      const text = String(id ?? '')
      return text.length <= 13 ? text : `${text.slice(0, 11)}…`
    }

    /** '2026-12-08T18:20:11' → '12-08 18:20'; the full value stays in `title`. */
    function planStamp(value) {
      const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/)
      return match ? `${match[2]}-${match[3]} ${match[4]}:${match[5]}` : ''
    }

    /** '2026-12-08T18:20:11' → '2026-12-08 18:20:11' (detail panel keeps the full value). */
    function planTimeFull(value) {
      const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(:\d{2})?/)
      return match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}${match[6] ?? ''}` : String(value ?? '')
    }

    function planKindLabel(kind) {
      const key = `plans.kind.${kind}`
      return DICT.en[key] || DICT.zh[key] ? t(key) : String(kind ?? '')
    }

    function planStatusLabel(status) {
      const key = `plans.status.${status}`
      return DICT.en[key] || DICT.zh[key] ? t(key) : String(status ?? '')
    }

    // Row actions are icons: a 26px square cannot wrap, so the column width
    // stops depending on the label language.
    const ICON_PATHS = {
      eye: ['M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z', 'M10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z'],
      ban: ['M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z', 'M4.1 11.9 11.9 4.1'],
      check: ['M2.5 8.4 6 11.9 13.5 4.1'],
    }

    function PlanIcon({ name, size = 14 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false',
      }, ICON_PATHS[name].map((d, index) => h('path', { key: index, d })))
    }

    function PlanBadge({ status }) {
      return h('span', { style: S.badge(PLAN_TONE[status]) }, planStatusLabel(status))
    }

    /** One line describing what the plan would write, built from its preview. */
    function planChanges(plan, preview) {
      const payload = plan.payload ?? {}
      if (plan.kind === 'batch-write') {
        return t('plans.mix', { creates: preview.creates ?? 0, updates: preview.updates ?? 0 })
      }
      if (plan.kind === 'full-list-delete') {
        return t('plans.filter', {
          filter: preview.filter ?? '(root)',
          cap: preview.cap ?? 0,
          total: preview.total ?? 0,
        })
      }
      if (plan.kind === 'metadata') {
        return t('plans.ops', { n: payload.operations?.length ?? preview.operations?.length ?? 0 })
      }
      if (plan.kind === 'wd') {
        return t('plans.bytes', {
          name: preview.name ?? payload.name ?? '',
          bytes: preview.bytes ?? payload.content?.length ?? 0,
        })
      }
      if (plan.kind === 'write') {
        const entity = preview.entity ?? payload.entity
        const action = preview.action ?? payload.action
        return entity ? `${entity} · ${action ?? ''}`.trim() : ''
      }
      return ''
    }

    /**
     * The detail panel reads like a form, not like a log: what the plan would
     * write and what it did, with the untranslated JSON one click away.
     */
    function PlanDetail({ detail, onClose, onResolve }) {
      const plan = detail.plan ?? {}
      const preview = detail.preview ?? {}
      const result = detail.result ?? null
      const rows = [
        [t('plans.detail.env'), plan.env],
        [t('plans.detail.kind'), planKindLabel(plan.kind)],
        [t('plans.detail.label'), plan.label],
        [t('plans.detail.created'), planTimeFull(plan.at)],
        [t('plans.detail.expires'), planTimeFull(plan.expiresAt)],
        [t('plans.detail.hash'), plan.hash ?? plan.digest],
      ].filter(([, value]) => value !== undefined && value !== null && value !== '')
      const changes = planChanges(plan, preview)
      const resolvable = plan.status === 'executing' || plan.status === 'unknown'

      return h('div', { style: S.card },
        h('div', { style: S.cardHead },
          h('div', { style: S.row },
            h('strong', null, t('plans.viewTitle', { id: planShortId(plan.id) })),
            plan.status ? h(PlanBadge, { status: plan.status }) : null),
          h('div', { style: S.row },
            resolvable ? h('button', { style: S.btn('accent'), onClick: onResolve }, t('plans.resolve')) : null,
            h('button', { style: S.btn(), onClick: onClose }, t('plans.viewClose')))),
        h('div', { style: S.metaGrid },
          rows.map(([label, value]) => h('div', { key: label },
            h('div', { style: S.metaLabel }, label),
            h('div', { style: S.metaValue }, String(value))))),
        changes ? h('div', { style: S.block },
          h('div', { style: S.metaLabel }, t('plans.detail.changes')),
          h('div', { style: S.metaValue }, changes)) : null,
        h('div', { style: S.block },
          h('div', { style: S.metaLabel }, t('plans.detail.result')),
          result === null
            ? h('div', { style: S.hint }, t('plans.detail.notRun'))
            : h('pre', { style: S.raw }, JSON.stringify(result, null, 2))),
        h('details', { style: S.details },
          h('summary', { style: S.summaryToggle }, t('plans.detail.raw')),
          h('pre', { style: S.raw }, JSON.stringify({ plan, preview, result }, null, 2))))
    }

    function PlansPane({ onError }) {
      useLocaleRevision()
      const [plans, setPlans] = useState(null)
      const [busy, setBusy] = useState('')
      const [detail, setDetail] = useState(null)

      const load = useCallback(async () => {
        try {
          const data = await api('GET', '/plans')
          setPlans(data.plans)
        } catch (error) {
          onError(error.message)
        }
      }, [onError])

      useEffect(() => { load() }, [load])

      const run = async (planId, fn) => {
        setBusy(planId)
        try {
          await fn()
        } catch (error) {
          onError(error.message)
        } finally {
          setBusy('')
        }
      }

      const cancel = (planId) => {
        if (!window.confirm(t('plans.cancelConfirm', { id: planId }))) return
        run(planId, async () => {
          const data = await api('POST', '/plans/cancel', { planId })
          setPlans(data.plans)
        })
      }

      const view = (planId) => run(planId, async () => {
        setDetail(await api('POST', '/plans/detail', { planId }))
      })

      const resolve = (planId) => {
        const note = window.prompt(t('plans.resolveNote'), '')
        if (note === null) return
        run(planId, async () => {
          await api('POST', '/plans/resolve', { planId, note })
          setDetail(null)
          await load()
        })
      }

      const actionsOf = (plan) => {
        const pending = busy === plan.id
        const style = S.iconSquare
        return h('div', { style: S.actions },
          h('button', {
            style: { ...style(), ...(pending ? { opacity: 0.45, cursor: 'default' } : null) },
            title: t('plans.view'), 'aria-label': t('plans.view'), disabled: pending,
            onClick: () => view(plan.id),
          }, h(PlanIcon, { name: 'eye' })),
          plan.status === 'pending'
            ? h('button', {
              style: { ...style('danger'), ...(pending ? { opacity: 0.45, cursor: 'default' } : null) },
              title: t('plans.cancel'), 'aria-label': t('plans.cancel'), disabled: pending,
              onClick: () => cancel(plan.id),
            }, h(PlanIcon, { name: 'ban' }))
            : (plan.status === 'executing' || plan.status === 'unknown')
              ? h('button', {
                style: { ...style('accent'), ...(pending ? { opacity: 0.45, cursor: 'default' } : null) },
                title: t('plans.resolve'), 'aria-label': t('plans.resolve'), disabled: pending,
                onClick: () => resolve(plan.id),
              }, h(PlanIcon, { name: 'check' }))
              : null)
      }

      if (!plans) return h('div', { style: S.hint }, t('loading'))
      if (plans.length === 0 && !detail) return h('div', { style: { ...S.card, color: T.muted } }, t('plans.empty'))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        h('p', { style: S.desc }, t('plans.desc')),
        plans.length === 0 ? null : h('div', { style: S.tableWrap },
          h('table', { style: S.planTable },
            // Fixed widths keep the summary column from being pushed across the
            // panel when the id/kind cell is narrow.
            h('colgroup', null, [92, 150, 72, undefined, 104, 92]
              .map((width, index) => h('col', { key: index, style: width ? { width: `${width}px` } : undefined }))),
            h('thead', null, h('tr', null,
              [t('plans.head.status'), t('plans.head.plan'), t('plans.head.env'), t('plans.head.summary'), t('plans.head.time'), t('plans.head.actions')]
                .map((cell, index, all) => h('th', {
                  key: cell,
                  style: index === all.length - 1 ? { ...S.th, textAlign: 'right' } : S.th,
                }, cell)))),
            h('tbody', null, plans.map((plan) => h('tr', { key: plan.id },
              h('td', { style: S.td }, h(PlanBadge, { status: plan.status })),
              h('td', { style: S.td },
                h('code', { style: S.planId, title: plan.id }, planShortId(plan.id)),
                h('div', { style: S.planKind }, planKindLabel(plan.kind))),
              h('td', { style: S.td }, plan.env),
              h('td', { style: { ...S.td, ...S.summaryCell }, title: plan.summary ?? '' }, plan.summary || t('plans.noSummary')),
              h('td', { style: S.td },
                h('div', { style: S.timeLine, title: String(plan.at ?? '') }, planStamp(plan.at)),
                h('div', { style: { ...S.timeLine, color: T.faint }, title: String(plan.expiresAt ?? '') }, planStamp(plan.expiresAt) ? `→ ${planStamp(plan.expiresAt)}` : '')),
              h('td', { style: S.tdAction }, actionsOf(plan))))))),
        detail ? h(PlanDetail, {
          detail,
          onClose: () => setDetail(null),
          onResolve: () => resolve(detail.plan.id),
        }) : null)
    }

    /** ---- Audit ----------------------------------------------------------- */

    function AuditPane({ onError }) {
      useLocaleRevision()
      const [entries, setEntries] = useState(null)

      useEffect(() => {
        let alive = true
        api('GET', '/audit?limit=100')
          .then((data) => { if (alive) setEntries(data.entries) })
          .catch((error) => { if (alive) onError(error.message) })
        return () => { alive = false }
      }, [onError])

      if (!entries) return h('div', { style: S.hint }, t('loading'))
      if (entries.length === 0) return h('div', { style: S.hint }, t('audit.empty'))

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        h('p', { style: S.desc }, t('audit.desc')),
        h('pre', { style: S.pre }, entries.map((entry) => JSON.stringify(entry)).join('\n')))
    }

    /** ---- Page ------------------------------------------------------------ */

    function SettingsPage() {
      useLocaleRevision()
      const [tab, setTab] = useState('env')
      const [config, setConfig] = useState(null)
      const [error, setError] = useState(null)

      const load = useCallback(async (next) => {
        if (next) {
          setConfig(next)
          return
        }
        try {
          const data = await api('GET', '/config')
          setConfig(data.config)
          setError(null)
        } catch (cause) {
          setError(cause.message)
        }
      }, [])

      useEffect(() => { load() }, [load])

      const tabs = [
        { id: 'env', label: t('tab.env') },
        { id: 'permissions', label: t('tab.permissions') },
        { id: 'plans', label: t('tab.plans') },
        { id: 'skills', label: t('tab.skills') },
        { id: 'audit', label: t('tab.audit') },
      ]

      return h('div', { style: S.page },
        h('h3', { style: { margin: 0, fontSize: '15px' } }, t('section.title')),
        h('p', { style: S.desc }, t('section.desc')),
        h(Banner, { error }),
        h('div', { style: S.tabs }, tabs.map((item) => h('button', {
          key: item.id,
          style: S.tab(tab === item.id),
          onClick: () => setTab(item.id),
        }, item.label))),
        !config
          ? h('div', { style: S.hint }, t('loading'))
          : tab === 'env'
            ? h(EnvironmentsPane, { config, reload: load, onError: setError })
            : tab === 'permissions'
              ? h(PermissionsPane, { config, reload: load, onError: setError })
              : tab === 'plans'
                ? h(PlansPane, { onError: setError })
                : tab === 'skills'
                  ? h(SkillPane)
                  : h(AuditPane, { onError: setError }))
    }

    function apply(ctx) {
      // The `locale` service may activate after this plugin (or never). Wire it
      // late-safely with `ctx.inject`; `<html lang>` already covers first paint.
      ctx.inject(['locale'], (withLocale) => {
        const locale = withLocale.locale
        localeService = locale
        withLocale.effect(() => () => {
          if (localeService === locale) localeService = null
        })
        const sync = () => {
          const live = activeIdOf(locale)
          if (live) activeLocale = localeFrom(live)
          notifyLocale()
        }
        sync()
        withLocale.effect(() => locale.subscribe?.(sync) ?? (() => {}))
        withLocale.effect(() => {
          try {
            return withLocale.on?.('locale/change', sync) ?? (() => {})
          } catch {
            return () => {}
          }
        })
      })

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'd365-agent',
        order: 32,
        // A thunk: the settings shell re-reads it on every projection, so the
        // nav row follows a language switch without re-registering.
        label: () => t('section.title'),
      }, SettingsPage))
    }

    // Cordis dependency injection: `ctx.slots` is only materialized once this
    // module declares the service it uses. Without this the module boots with a
    // context that has no SlotHandle, and `ctx.slots.inject` throws.
    return { inject: ['slots'], apply }
  },
})
