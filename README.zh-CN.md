# d365-agent

[English](README.md) · **简体中文**

DeepSeek Harness（DSH）插件，做 Dynamics 365 / Dataverse 的事：**34 个受控原语**、用 Markdown 写的**技能**、本地配置页。所有调用走同一个网关，所有写操作一律 *计划 → 确认 → 执行*。

状态：**alpha 0.6.5**，见 [CHANGELOG](CHANGELOG.zh-CN.md)。

- 架构：[docs/architecture.zh-CN.md](docs/architecture.zh-CN.md)
- 验收记录：[docs/acceptance.zh-CN.md](docs/acceptance.zh-CN.md)
- 自己写技能：[docs/adding-skills.zh-CN.md](docs/adding-skills.zh-CN.md)

## 设计

两条轴，一道门：

- **原语**是通用的、一致的、受控的：34 个工具覆盖管理员在 maker 界面里会做的操作。
- **技能**是 Markdown 的作业指导书：加一个业务流程 = 加一个 `.md`，不用发版。
- **一道门**：环境 × 操作类决定能跑什么；写操作永远需要人确认过的计划。

能力增长靠数据，不靠发版。

## 环境要求

- 带插件能力的 DeepSeek Harness（推荐桌面版）。
- 只用 Node 内置模块：无第三方依赖、无原生模块。
- 一个 Dataverse 环境和一个应用用户（client id + client secret），并授予需要的角色/权限。

## 安装

```text
plugin_manager install_bundle target=<本仓库所在路径>
```

也可以在 DSH 插件管理器里装这个目录。新会话里就能看到工具。

插件代码（`index.js`、`tools/`、`lib/`）**不会热重载**：更新后重启 DSH。配置页（`client.js`）只需浏览器刷新（F5）。

## 配置

```text
dv_env action=save environment=dev url=https://contoso-dev.crm5.dynamics.com tenantId=<tenant-id> clientId=<app-id> clientSecret=<secret>
dv_env action=check environment=dev
dv_env action=permissions environment=dev
```

- 能力只在**设置页**（插件 → D365 Agent → 插件设置页）开/关；没有 `set-permission` 动作，`dv_env action=permissions` 只读展示当前矩阵。
- 默认开启：`data.read`、`metadata.read`、`ops.read`。
- 默认关闭：所有写类——`data.write`、`data.delete`、`data.access`、`metadata.write`、`webresource.write`、`solution.write`、`security.write`、`message.invoke`、`workflow.write`、`plugin.write`、`ops.write`；另外 `role.admin`（查看角色成员与权限明细）也默认关闭，`dv_security` 的读取要先开它。
- 迁移是"组合"而不是一个开关：跨环境搬记录 = 源端 `data.read` + 目标端 `data.write`。运行时无法可靠区分"迁移"和"普通读写"，所以矩阵里不再放一个拦不住的 `data.migrate`。
- 安全配置是单独的闸门：对 `systemusers`、`roles`、`fieldpermissions`、`teams`、`businessunits`、`fieldsecurityprofiles`，以及 `workflows`、`webresources`、插件注册表的写入，即使看起来只是 POST/PATCH，也必须 `security.write` / `workflow.write` / `webresource.write` / `plugin.write`；网关按路径再校验一次，绕过工具层也拦得住。
- 密钥写入 `secrets.json`（权限 0600），`config.json` 只引用。解析顺序：`config.json` 内联值 → 已保存的密钥 → `clientSecretEnv` 指向的变量 → `D365_<ENV>_<KIND>` → `D365_<KIND>`。因此已保存的密钥优先于 CI 变量：CI 环境请在页面上清掉密钥（或不填），环境变量才会生效。
- 认证：应用用户 + 客户端密钥（client credentials）。本版不支持委托登录或 OBO。

## 一次调用怎么走

```
模型 → dv_* 工具 → 网关（环境 → 能力 → 确认 → 认证/审计）→ Dataverse
```

- **环境门**：环境必须已注册，凭据可解析。
- **能力门**：工具映射到 16 个操作类之一，环境必须允许该类。
- **确认门**：写工具先返回计划（对象、数量、旧值→新值、影响），人确认后执行一次，10 分钟过期。
- **审计**：每次调用记录谁、哪个环境、哪个工具、结果。

技能文件是纯文本：它只能产出指令，不能新增工具、不能调 Dataverse、不能读凭据。

## 工具

| 工具 | 所需能力 | 说明 |
| --- | --- | --- |
| `dv_env` | —（本地） | 注册环境、测试连通、查看/修改权限矩阵 |
| `dv_whoami` | data.read | 我是谁、哪个组织、什么角色 |
| `dv_search` | data.read | 全组织全文检索（需开启相关性搜索） |
| `dv_org` | data.read | 组织身份与常用设置（只读） |
| `dv_query` | data.read | 检索 / 计数 / 分组 / FetchXML / 分页 |
| `dv_write` | data.write | 新增 / 更新 / upsert / 关联 / 批量 |
| `dv_delete` | data.delete | 按 GUID 或按条件（预览后计划）删除，级联按关系设置 |
| `dv_access` | data.access | 分享 / 改分享 / 收回 / 换负责人 |
| `dv_state` | data.write | 赢单·输单·关单·重开（商机/报价/订单/案例） |
| `dv_metadata_read` | metadata.read | 表 / 列 / 窗体 / 视图 / 选项集 / 关系 |
| `dv_metadata_write` | metadata.write | 列 / 选项值 / 表 / 关系 / 视图列（计划发布） |
| `dv_view` | metadata.write（发布需 solution.write） | 系统视图：新建 / 改（改名、增删列）/ 删；默认发布 |
| `dv_form` | metadata.write（发布需 solution.write） | 主窗体 FormXml：查看 / 加字段 / 删字段 / 改显示名；默认发布 |
| `dv_webresource` | webresource.write（预览读取需 webresource.read） | Web 资源的新增与更新；`preview` 生成沙箱化的本地 HTML 预览 |
| `dv_translate` | metadata.read / metadata.write | 按语言的本地化显示名，改完发布 |
| `dv_solution` | solution.write | 解决方案、组件、发布、导出 / 导入 |
| `dv_security` | security.write（读取需 role.admin） | 角色、团队、成员、权限 |
| `dv_invoke` | 按消息映射 | 单条消息逃生口；未登记的消息拒绝 |
| `dv_duplicate` | data.read / data.write | 重复规则、重复检查、合并 |
| `dv_attachment` | data.read / data.write / data.delete | 附件与文件列：列 / 下载 / 上传 / 删除 |
| `dv_job` | ops.read / ops.write | 系统作业：列表 / 详情 / 取消 |
| `dv_diag` | ops.read | 插件跟踪日志与失败作业摘要 |
| `dv_audit` | data.read | 平台审计：谁改了什么、旧值→新值 |
| `dv_workflow` | data.read / workflow.write | 工作流、业务规则、操作：查看/详情、启用/停用 |
| `dv_pluginreg` | data.read / plugin.write | 插件程序集、类型、步骤、映像：查询 + 建/启停/改/删步骤与映像 |
| `dv_import` | data.read / data.write | CSV 经平台导入引擎（解析→转换→导入）与导出 |
| `dv_diff` | metadata.read（两端） | 跨环境比对元数据：表 / 列 / 选项集 / 视图列 |
| `dv_assess` | metadata.read（导出需 solution.write） | 解决方案导入预演：会新建、覆盖、缺依赖什么 |
| `dv_fieldsecurity` | data.read / data.write / data.delete | 字段安全配置文件与列权限：列表/检查/授予/撤销/指派 |
| `dv_chart` | data.read | 系统 / 个人图表：列表与定义（只读） |
| `dv_dashboard` | data.read | 仪表板（systemform type 0）：列表、布局 XML、引用的视图/图表（只读） |
| `dv_sitemap` | data.read | 站点地图与模型驱动应用：列表 / 详情 / 应用清单（只读） |
| `dv_activity` | data.read / data.write | 任务、电话、约会、邮件：列表，带 regarding 创建，完成 |
| `dv_queue` | data.read | 队列与队列项（只读；入队与路由不在范围内） |

写工具共用一个契约：计划 → 确认 → 执行；元数据与批量计划 10 分钟过期，且绑定环境与内容哈希。

## 技能

插件自带 12 个内置技能。每个技能都是「适用场景 / 前置检查 / 步骤 / 成功校验 / 失败与回滚」五段，边界写明"做不到的事请去 UI"，不编造替代路径。

基础流程：

- `d365-agent-changes`——通用变更流程：先读结构 → 计划 → 确认 → 执行 → 发布并验证。
- `d365-agent-metadata-compare`——对比两个环境，输出并排差异与风险提示。
- `d365-agent-migration`——跨环境搬记录：先对齐结构，再按批迁移并抽样验证。

日常运维与治理（为什么这样拆、哪些刻意不做，见 [docs/xrmtoolbox-skills.zh-CN.md](docs/xrmtoolbox-skills.zh-CN.md)）：

- `d365-agent-bulk-edit`——批量改数 / 批量删除：计数抽样 → 旧值快照 → 分批计划 → 执行并核对失败明细。
- `d365-agent-query-analysis`——查询与数据画像：OData、FetchXML 关联聚合、按视图口径计数。
- `d365-agent-plugin-troubleshooting`——插件与异步作业排障：注册面 → 跟踪日志 → 异步作业 → 才动注册。
- `d365-agent-solution-release`——解决方案发布：导入预演 → 导出 → 导入 → 跟作业 → 按实体发布 → 采样验证。
- `d365-agent-security-review`——权限核查：用户角色与团队继承、权限深度、跨环境对比、记录级与列级。
- `d365-agent-field-usage`——列的引用面：改属性前先查表单/视图/流程/插件对它的依赖。
- `d365-agent-metadata-docs`——元数据文档：表列字典、选项集、关系级联、Mermaid ERD。
- `d365-agent-audit-investigation`——审计追溯：单条时间线、按人/时段查、旧值→新值、定向回滚计划。
- `d365-agent-webresource-maintenance`——Web 资源发布：查引用、备份、小步写入、发布、强刷回归。

在设置页「技能」里管理：启停、用文件选择器导入本地 `.md`、更新、移除。添加时会把你选中的文件复制到插件数据目录（`<数据目录>/skills/`）；移除删掉的是这份复制，你选择的原文件不会被改动。内置技能只能停用。改动只影响本机，新会话需重启 DSH。

三个来源，一个优先级：**本地 > 社区 > 内置**。本地文件用同一个 `name` 就能覆盖社区或内置技能，团队改流程不必 fork 项目。

- **内置**：`skills/<名字>/SKILL.md`（英文镜像 `SKILL.en.md` 可选但建议成对），加载器自动发现，不需要改代码。
- **社区**：`other_skills/*.md` 扁平文件，通过 PR 贡献，合并即批准，见 [other_skills/README.md](other_skills/README.md)。
- **本地**：`<数据目录>/skills/*.md`，或在设置页添加任意路径。

自己写技能（文件格式、质量清单、私有技能放哪、排障）：[docs/adding-skills.zh-CN.md](docs/adding-skills.zh-CN.md) · [English](docs/adding-skills.md)。

## 诚实边界

- 窗体：`dv_form` 只改**主窗体**的字段（加/删/改显示名），自定义子窗体、分栏布局、设计器级操作仍在浏览器里做。
- 不做 N:N 数据迁移；不做云流编辑、SSRS 报表、备份恢复、环境生命周期（PPAC）。
- 没有 ribbon diff、站点地图、图表/仪表板的写入口；不改列类型、不配自动编号、不建备用键——这些在 UI 或解决方案里做。删列/删表支持为「计划 + 确认」动作（`plan-delete-attribute`、`plan-delete-entity`）；插件程序集上传**不支持**，请走 UI 或解决方案。
- 删除确认后即最终；**没有 restore 动作**——软删除记录只有在回收站窗口内由别的入口（UI）还原才可能回来，且没人保证窗口有多长。
- 导入是异步的：服务返回 `ImportJobId` 时工具会带出来，用 `dv_job action=get id=<ImportJobId>` 跟结果；没带就用 `dv_job action=list type=203 state=all` 找最近一条。
- 直连拦截能识别把 org URL 当参数传的常见形态；手写 `curl` 仍可绕过。网关不是网络边界。
- 批量结果按请求归属、不靠猜：每个子请求带 `Content-ID`，服务端回显就按 id 映射；没有回显时，段数、结构、`@odata.context`
  必须与请求顺序一致才按顺序映射；任何异常整块标 `unknown`（先核对再重试）。
- `dv_invoke` 是逃生口不是万能钥匙：未登记消息按 `message-unclassified` 拒绝。
- `dv_webresource action=preview` 不在聊天里渲染：它只写一个本地文件，资源跑在 `sandbox="allow-scripts"`（opaque origin）的 iframe 里，CSP 禁止一切外部请求、表单、弹窗与顶层跳转；上限 256KB、仅 HTML、每次都要确认。是否打开这个文件由你决定，其中的脚本也碰不到 DSH 页面和网络。
- 翻译：Web API 没有翻译包导入导出，`dv_translate` 只改显示名标签。

## 开发

```text
node --test test/*.test.js
```

项目没有外部依赖、没有构建步骤；`client.js` 是 DSH Web 壳直接加载的纯 ESM。

## 发布

在仓库的 `NPM_TOKEN` secret（Settings → Secrets and variables → Actions）里放一个 npm token，然后推版本标签：

```text
npm version patch        # 改 package.json 并生成 vX.Y.Z 标签
git push --follow-tags   # 触发 .github/workflows/publish.yml
```

工作流会校验「标签版本 = package.json 版本」、跑 `node --test`，再带 provenance 发布。只推 `main` 不会发布。全新包名会先走 npm 的 staged publish 审核，第一版可能要等一段时间才出现。

## 许可证

[MIT](LICENSE)——可以用、可以改、可以分发，保留版权声明即可。
