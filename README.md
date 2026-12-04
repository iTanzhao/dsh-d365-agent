# dsh-d365-agent

面向 D365 / Dataverse 的 DSH 插件：工具层原语 + Markdown Skill + 配置页面，按环境授予操作类。

当前版本 **0.3.0（alpha）**，变更见 `CHANGELOG.md`。

设计见 `docs/architecture.md`（v0.2）与 `docs/d365-agent.drawio`。

## 安装（本机 DSH）

```text
plugin_manager install_bundle target=<repo-root>
```

或在 DSH 插件管理里安装本目录。安装后新会话生效。

插件代码（`index.js`、`tools/`、`lib/`）不热重载：每次更新后要重启 DSH 才会加载新工具；`client.js` 是页面代码，F5 即可。

## 配置

1. `dv_env action=save environment=dev url=https://contoso-dev.crm5.dynamics.com tenantId=<租户ID> clientId=<应用ID> clientSecret=<密钥>`
2. `dv_env action=check environment=dev` —— 真实请求一次 WhoAmI / organization / systemuser。
3. `dv_env action=permissions environment=dev` 查看操作类，按需开启（`action=set-permission`）。

默认开启：`data.read`、`metadata.read`、`ops.read`。
默认关闭：所有写类（`data.write`/`data.delete`/`data.access`/`metadata.write`/`webresource.write`/`solution.write`/`security.write`/`message.invoke`/`ops.write`/`data.migrate`）。

凭据只写 `secrets.json`（0600），`config.json` 只存引用。环境变量 `D365_<ENV>_<KIND>` 优先于文件（用于 CI）。

## 工具

| 工具 | 操作类 | 说明 |
| --- | --- | --- |
| `dv_env` | — | 环境注册 / 连接测试 / 权限矩阵 |
| `dv_whoami` | data.read | 当前身份、组织、角色 |
| `dv_search` | data.read | 组织级全文搜索（需环境开启相关性搜索） |
| `dv_org` | data.read | 组织身份与常用设置（只读） |
| `dv_query` | data.read | 查询 / 计数 / 分组 / FetchXML |
| `dv_write` | data.write | 增改 / upsert / 关联 / 批量 |
| `dv_delete` | data.delete | 按 GUID 删除（级联按关系设置） |
| `dv_access` | data.access | 分享 / 修改 / 收回 / 负责人 |
| `dv_state` | data.write | 赢单 / 输单 / 关闭 / 重开 |
| `dv_metadata_read` | metadata.read | 表 / 列 / 窗体 / 视图 / 选项集 / 关系 |
| `dv_metadata_write` | metadata.write | 加改列、选项值、表名、视图列（计划后执行） |
| `dv_webresource` | webresource.write | Web 资源增改发 |
| `dv_solution` | solution.write | 解决方案 / 发布 / 导出导入 |
| `dv_security` | security.write | 角色 / 成员 / 权限 |
| `dv_invoke` | 按消息映射 | 单条消息逃生口，未登记一律拒绝 |
| `dv_duplicate` | data.read / data.write | 重复规则 / 查重（RetrieveDuplicates）/ 合并 |
| `dv_attachment` | data.read / data.write / data.delete | 备注附件与文件列：list / download / upload / delete |
| `dv_job` | ops.read / ops.write | 系统作业：列表 / 详情 / 取消 |
| `dv_diag` | ops.read | 插件跟踪日志、失败作业摘要 |
| `dv_audit` | data.read | 审计历史：谁改的、改前改后（需表/列开启审计） |
| `dv_view` | metadata.write（发布另需 solution.write） | 系统视图：建 / 改（改名、加列、删列）/ 删，默认发布 |
| `dv_workflow` | data.read / workflow.write | 经典工作流 / 业务规则 / 操作：列表、触发器、范围与定义；activate/deactivate 启停 |
| `dv_form` | metadata.write（发布另需 solution.write） | 主窗体 FormXml：list / show / 加字段 / 删字段 / 改显示名，默认发布（只支持主窗体） |
| `dv_pluginreg` | data.read / plugin.write | 插件程序集 / 类型 / 步骤 / 映像：查询 + 建步骤、启停、改过滤列、加/删映像 |
| `dv_import` | data.write / data.read | CSV 导入（平台引擎：解析→转换→导入）与导出 |
| `dv_diff` | metadata.read（两端） | 两环境元数据对照：表 / 列（类型、必填、长度）/ 选项集值 / 视图列，只回差异 |
| `dv_assess` | metadata.read（导出另需 solution.write） | 解决方案导入预演：读包 → 目标元数据对照 → 会建/会覆盖/会缺依赖，不导入任何东西 |
| `dv_fieldsecurity` | data.read / data.write / data.delete | 字段安全配置文件与列级权限：list / check / grant / revoke / assign（列须先启用字段安全） |
| `dv_chart` | data.read | 系统/个人图表：列表，查看数据与呈现 XML（只读） |
| `dv_dashboard` | data.read | 仪表板（systemform type 0）：列表、布局 XML 与引用的列表/图表（只读） |
| `dv_sitemap` | data.read | 站点地图（区域/分组/子区域）与模型驱动应用：列表/查看/应用清单（只读） |
| `dv_activity` | data.read / data.write | 任务/电话/预约/邮件：列表、新建（带关联对象）、完成（状态更新） |
| `dv_queue` | data.read | 队列与队列项：列表、某队列里等待的工作（只读，入队/路由不实现） |
| `dv_translate` | metadata.read / metadata.write | 本地化显示名：按语言读取、写入标签并发布（Web API 无翻译 zip 导入导出） |

写操作统一「计划 → 确认 → 执行」；元数据与批次计划 10 分钟过期、与环境和内容 hash 绑定。

## 原生 Skill

- `d365-agent-changes`：通用变更流程
- `d365-agent-migration`：跨环境记录迁移
- `d365-agent-metadata-compare`：跨环境结构对照

设置页「技能」标签可以查看全部技能（名称/来源/说明）、按本机启用或停用、用文件选择器导入本地 `.md`（内置技能只能停用，不能删除）。启停是本地设置，重启 DSH 后对新会话生效。

## 边界（诚实说明）

- 表单 XML：`dv_form` 只改主窗体的字段（加/删/改标签）；自定义子窗体、多列布局与设计器级调整仍在 UI 里改。
- N:N 关联不迁移；cloud flow 编辑、SSRS 报表、备份恢复不在范围内。
- 直连 Dataverse 的拦截（`guard`）只能识别常见工具参数里的组织 URL；用 curl 拼原始请求仍可绕过，网关不是网络层，这是已知限制。
- 身份只支持应用用户 + 客户端密钥；「以我之名执行」需要委托登录，v1 不做。

## 开发

```text
node --test test/*.test.js
```

无外部依赖，只用 Node 内置模块与 fetch。
