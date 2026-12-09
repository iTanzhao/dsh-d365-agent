/**
 * The operation classes and the message-name -> class table.
 *
 * The permission matrix is keyed by operation class, never by tool name: a
 * tool is a way to express an operation, not an authority of its own. Adding a
 * tool does not add a grant, and a new message that nobody classified is
 * refused instead of defaulting to "allowed".
 *
 * There is deliberately no `data.migrate` class. "Move records between
 * environments" is `data.read` on the source plus `data.write` on the target,
 * and no runtime check can tell that composition apart from ordinary reads
 * and writes. A class nothing enforces would be a promise the code does not
 * keep, so migration is documented as that composition instead.
 */
export const CAPABILITIES = Object.freeze([
  { id: 'data.read', label: '读取业务数据', group: '数据', default: true },
  { id: 'data.write', label: '新增、修改、Upsert 记录', group: '数据', default: false },
  { id: 'data.delete', label: '删除记录（级联按关系设置）', group: '数据', default: false },
  { id: 'data.access', label: '分享、分配、收回记录访问', group: '数据', default: false },
  { id: 'metadata.read', label: '查看表结构、窗体、视图', group: '元数据', default: true },
  { id: 'metadata.write', label: '修改表结构、窗体、视图', group: '元数据', default: false },
  { id: 'webresource.write', label: '新增或修改 Web 资源（可执行代码）', group: '元数据', default: false },
  { id: 'solution.write', label: '解决方案、组件与发布（回退路径最短）', group: '解决方案', default: false },
  { id: 'security.write', label: '角色、团队与成员（影响权限边界）', group: '安全', default: false },
  { id: 'role.admin', label: '查看角色成员与权限明细', group: '安全', default: false },
  { id: 'message.invoke', label: '调用写类平台消息', group: '平台消息', default: false },
  { id: 'workflow.write', label: '激活、停用工作流与业务规则', group: '自动化', default: false },
  { id: 'plugin.write', label: '注册、修改插件步骤与映像', group: '扩展', default: false },
  { id: 'ops.read', label: '查看异步作业与诊断', group: '运维', default: true },
  { id: 'ops.write', label: '作业控制（取消、删除）', group: '运维', default: false },
])

/** @type {Map<string, typeof CAPABILITIES[number]>} */
export const CAPABILITY_BY_ID = new Map(CAPABILITIES.map((item) => [item.id, item]))

/**
 * Message name -> operation class. Every write-capable message the model may
 * reasonably call is listed; anything missing is refused by `classifyMessage`.
 */
const MESSAGE_CLASS = new Map(
  Object.entries({
    Retrieve: 'data.read',
    RetrieveMultiple: 'data.read',
    RetrieveSingleProperty: 'data.read',
    WhoAmI: 'data.read',
    RetrieveCurrentOrganization: 'data.read',
    RetrieveVersion: 'data.read',
    RetrieveEntityChanges: 'data.read',
    RetrievePrincipalAccess: 'data.read',
    RetrieveUserPrivileges: 'data.read',
    RetrieveSharedPrincipalsAndAccess: 'data.read',
    RetrieveDependenciesForDelete: 'metadata.read',
    RetrieveMissingDependencies: 'metadata.read',
    RetrieveDependenciesForUninstall: 'metadata.read',
    Create: 'data.write',
    Update: 'data.write',
    Upsert: 'data.write',
    CreateMultiple: 'data.write',
    UpdateMultiple: 'data.write',
    UpsertMultiple: 'data.write',
    Merge: 'data.write',
    SendEmail: 'data.write',
    ExecuteWorkflow: 'data.write',
    WinOpportunity: 'data.write',
    LoseOpportunity: 'data.write',
    CloseOpportunity: 'data.write',
    CloseIncident: 'data.write',
    ReopenIncident: 'data.write',
    CloseQuote: 'data.write',
    ReopenQuote: 'data.write',
    CloseOrder: 'data.write',
    ReopenOrder: 'data.write',
    Delete: 'data.delete',
    DeleteMultiple: 'data.delete',
    Assign: 'data.access',
    GrantAccess: 'data.access',
    ModifyAccess: 'data.access',
    RevokeAccess: 'data.access',
    AddUserToRecordTeam: 'data.access',
    RemoveUserFromRecordTeam: 'data.access',
    AddMembersTeam: 'security.write',
    RemoveMembersTeam: 'security.write',
    CreateRolePrivileges: 'security.write',
    ModifyRolePrivileges: 'security.write',
    RevokeRolePrivileges: 'security.write',
    PublishAllXml: 'solution.write',
    PublishXml: 'solution.write',
    ImportSolution: 'solution.write',
    ExportSolution: 'solution.write',
    AddSolutionComponent: 'solution.write',
    RemoveSolutionComponent: 'solution.write',
    CloneAsPatch: 'solution.write',
    CloneAsSolution: 'solution.write',
    DeleteAndPromote: 'solution.write',
  }),
)

/**
 * Operation class for a Dataverse message name, or undefined when the table
 * has no entry. The gateway refuses undefined rather than guessing.
 * @param name - message name, e.g. "PublishAllXml".
 */
export function classifyMessage(name) {
  return MESSAGE_CLASS.get(String(name ?? '').trim())
}

/** Every message name the table knows, for error hints and docs. */
export function knownMessages() {
  return [...MESSAGE_CLASS.keys()].sort()
}

/** Tool name -> default operation class, used for the permission matrix view. */
export const TOOL_CAPABILITIES = Object.freeze({
  dv_env: null,
  dv_query: 'data.read',
  dv_write: 'data.write',
  dv_delete: 'data.delete',
  dv_access: 'data.access',
  dv_state: 'data.write',
  dv_whoami: 'data.read',
  dv_search: 'data.read',
  dv_org: 'data.read',
  dv_webresource: 'webresource.write',
  dv_attachment: 'data.read',
  dv_metadata_read: 'metadata.read',
  dv_metadata_write: 'metadata.write',
  dv_solution: 'solution.write',
  dv_security: 'security.write',
  dv_invoke: 'message.invoke',
  dv_duplicate: 'data.read',
  dv_job: 'ops.read',
  dv_diag: 'ops.read',
  dv_import: 'data.read',
  dv_audit: 'data.read',
  dv_view: 'metadata.read',
  dv_workflow: 'workflow.write',
  dv_pluginreg: 'plugin.write',
  dv_form: 'metadata.write',
  dv_diff: 'metadata.read',
  dv_assess: 'metadata.read',
  dv_fieldsecurity: 'security.write',
  dv_chart: 'metadata.read',
  dv_dashboard: 'metadata.read',
  dv_sitemap: 'metadata.read',
  dv_activity: 'data.read',
  dv_queue: 'data.read',
  dv_translate: 'metadata.read',
})
