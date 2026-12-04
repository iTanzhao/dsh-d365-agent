# XrmToolBox 工具 → dsh-d365-agent 技能：选型与落地方案

> 状态：已落地（alpha 0.4.0）· 2026-12-04
> 对象：XrmToolBox 插件目录（<https://www.xrmtoolbox.com/plugins/>，页面自称 521 个工具）里下载量靠前的工具
> 结论产物：9 个新增内置技能，见文末对照表

## 1. 结论

XrmToolBox 的价值在于**把一件件重复的 Dataverse 操作变成固定步骤**，这正好是技能（skill）要装的东西；但只有原语能先读后写、写完能验证的那部分才值得做成技能。

按「下载量 × 能否写成可重复步骤 × 原语是否闭环 × 误操作代价」筛完，值得做成内置技能的集中在 9 类：批量数据、查询画像、插件排障、解决方案发布、权限核查、列引用面、元数据文档、审计追溯、Web 资源发布。其余工具要么原语不覆盖（如 ribbon diff、自动编号、回收站），要么和已有技能重叠（如环境结构对比、数据迁移），要么根本不该由 agent 代劳（如批量触发工作流）。

一条原则贯穿全部技能：**原语做不到的事，在「失败与回滚」里明确写"不能做，请去 UI"**，不允许技能里出现"想办法绕过去"的写法。技能的可信度来自边界诚实，而不是覆盖面大。

## 2. 判定标准

一个 XrmToolBox 工具值得做成技能，要同时满足：

1. **可重复**：是"每次都这么干"的流程，不是一次性设计器操作。Ribbon Workbench 改一次布局能用半年，不适合；批量改数每天都在发生，适合。
2. **能闭环**：读 → 写 → 读回复验，三步都有原语。只有写法没有读法的不能做（例如自动编号规则，能读到但改不了）。
3. **可预防**：误操作代价高，但可以通过"先计数、先预览、先备份"降下来。技能的价值就是把这几步固化。
4. **不能一句话绕过**：如果一个 `dv_invoke` 就能安全完成，就不需要技能。

判定三档：

- ✅ 直接技能化：原语闭环，流程稳定。
- 🟡 部分覆盖：核心动作能做，但若干关键属性改不了，技能里必须写明缺口。
- ✗ 不做：无原语，或不该由 agent 做。

## 3. 对照矩阵

下载数为目录页显示的总下载量（约数，仅用于排序参考）。

### 3.1 数据与查询

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| FetchXML Builder | 108 万 | 可视化拼 FetchXML、聚合、关联 | `dv_query` fetchxml / group / count | ✅ | `query-analysis` |
| FetchXml Tester | 18 万 | 跑 fetch 看结果 | `dv_query` fetchxml | ✅ | 同上 |
| FetchXML/View Record Counter | 31 万 | 数视图里有几条 | `dv_query` view / count | ✅ | 同上；视图口径唯一可信来源 |
| Bulk Data Updater | 42 万 | 按条件批量改字段 | `dv_write` plan-batch | ✅ | `bulk-edit` |
| Bulk Delete | 8.4 万 | 按条件删记录 | `dv_delete` plan-filter | ✅ | 同上；无恢复原语，必须预览 |
| Export to Excel | 30 万 | 导出数据到表格 | `dv_import` export（CSV） | 🟡 | 只能出 CSV，Excel 交给本地 office 技能 |
| SQL 4 CDS | 42 万 | 用 SQL 语法查/改 | 无 | ✗ | 平台没有 SQL 端点；用 OData/FetchXML 表达同一件事 |
| Data Transporter | 39 万 | 环境间搬数据 | `dv_query` + `dv_write` plan-batch | ✅ | 已由 `d365-agent-migration` 覆盖 |
| DataImport++ | 7.7 万 | CSV 导入 | `dv_import` plan-import/execute | ✅ | 已由 `d365-agent-migration` 覆盖 |
| Recycle Bin | 21 万 | 恢复已删记录 | 无 | ✗ | 删除不可逆，只有这条边界要写死 |

### 3.2 元数据与文档

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| Metadata Browser | 32 万 | 浏览表/列/关系 | `dv_metadata_read` | ✅ | 并入 `metadata-docs` |
| Metadata Document Generator | 13 万 | 生成表列字典 | `dv_metadata_read` | ✅ | `metadata-docs` |
| ERD Creator | 26 万 | 画 ER 图 | `relationships` + Mermaid | ✅ | 同上 |
| Attribute Usage Inspector | 20 万 | 查某列被谁引用 | forms/views/workflow/chart/pluginreg | ✅ | `field-usage` |
| Attribute Manager | 27 万 | 改列属性 | `plan-update-attribute` | 🟡 | 改不了 schema name、类型、删除 |
| Attribute Editor | 25 万 | 同上，单列编辑 | 同上 | 🟡 | 同上 |
| Clone Field Definitions | 24 万 | 把列定义复制到另一张表 | 读定义 + `plan-add-attribute` | 🟡 | 是重建不是克隆：视图/表单引用不会跟着走 |
| Option Set Editor | 8.9 万 | 编辑选项集 | `plan-add-options` | 🟡 | 只能追加值，不能改/删已有值 |
| Auto Number Manager | 20 万 | 配自动编号 | 无写原语 | ✗ | `autonumberformat` 只读 |
| Alternate Key Manager | 4.6 万 | 建备用键 | `keys` 只读 | ✗ | 无创建原语 |
| System Customization Comparer | 7.7 万 | 两环境结构对比 | `dv_diff` | ✅ | 已由 `d365-agent-metadata-compare` 覆盖 |
| Easy Translator | 30 万 | 批量翻译显示名 | `dv_translate` | 🟡 | 只覆盖表和列标签，选项集/表单标签不行 |
| Iconator | 24 万 | 换实体图标 | 无专用原语 | ✗ | 图标是 Web 资源 + 元数据映射，无映射写入口 |

### 3.3 表单、视图与界面

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| View Designer | 29 万 | 编辑视图列/筛选 | `dv_view` update | 🟡 | 只支持加列/删列/改名，不控宽度和顺序 |
| View Layout Replicator | 24 万 | 把一个视图布局套到多个 | `dv_view` add/remove | 🟡 | 同上，逐视图调用 |
| FormXml Manager | 20 万 | 改表单 XML | `dv_form`（仅主窗体加删列/改标签） | 🟡 | 复杂布局仍需 UI |
| Form related tools | 19 万 | 表单批量操作 | 同上 | 🟡 | 同上 |
| SiteMap Editor | 24 万 | 改导航 | `sitemap` 只读 | ✗ | 无写原语 |
| Ribbon Workbench | 51 万 | 改命令栏 | 无（ribbon diff） | ✗ | 读不到也写不了 diff，必须在 UI 或解决方案 XML 做 |
| Chart Editor | 28 万 | 编辑图表 | `dv_chart` 只读 | ✗ | 图表设计器不在原语范围 |
| Dashboard Transfer | 19 万 | 搬仪表板 | `dv_dashboard` 只读 | ✗ | 同上 |
| WebResources Manager | 42 万 | 改脚本/样式并发布 | `dv_webresource` list/get/create/update/publish | ✅ | `webresource-maintenance`；无删除/重命名 |
| PCF Builder / Early Bound / TypeScript | 49 万 | 生成代码骨架 | 无 | ✗ | 代码生成不是本插件职责，生成物也没有落地原语 |

### 3.4 安全

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| Role Editor / Compare Security Roles / Role Replicator | 16 万 | 编辑、对比、复制角色 | `dv_security` roles / role-privileges / assign-role | ✅ | `security-review` |
| Access Checker | 19 万 | 谁能访问这条记录 | `dv_access` check | ✅ | 同上；只到记录级，不解释完整继承链 |
| Users,Team and Security Role Report | 24 万 | 用户角色报表 | `dv_security` user-roles / who-has-role | ✅ | 同上 |
| FLS Bulk Updater | 12 万 | 批量改列级安全 | `dv_fieldsecurity` grant/revoke | 🟡 | 逐列调用，不支持批量 profile 编辑或新建 profile |
| Field Security Profile 管理 | — | 建 profile、配权限 | `dv_fieldsecurity` list/grant/assign | 🟡 | 能授权能挂人，不能新建 profile |

### 3.5 解决方案与 ALM

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| Solution Transfer Tool | 31 万 | 导出/导入解决方案 | `dv_solution` export/import + `dv_assess` | ✅ | `solution-release`；导出为非托管包 |
| Asynchronous Solution Import | — | 监控导入进度 | `dv_job` type=203 | ✅ | 同上 |
| Solution Components Mover | 20 万 | 把组件加进解决方案 | `plan-add-components` | 🟡 | 只能加，不能移除 |
| Solution Checker | — | 静态检查 | `dv_assess` | 🟡 | 只按 MetadataId 核对表/列，不预测数据错误，两者不等价 |
| Solution History | 18 万 | 看导入历史 | 无（用 `dv_job`） | 🟡 | 只有作业记录，没有版本化历史 |
| Solution Layers Explorer | 8.8 万 | 看谁覆盖了组件 | 无 | ✗ | 无分层读原语 |
| Managed Solution Deletion | — | 删托管解决方案 | 无 | ✗ | 破坏性操作，故意不做 |
| Assembly Recovery Tool | — | 从数据库找回程序集 DLL | 无 | ✗ | 不能上传/下载程序集 |
| Environment Variable Manager | 8.2 万 | 改环境变量 | 记录级 `dv_write` | 🟡 | 值能改，定义 schema 属元数据，读得到写不了 |
| Delta steps between environments | 21 万 | 对比两环境插件步骤 | `dv_pluginreg` steps ×2 + 人工对齐 | 🟡 | 能读能比，没有自动 delta 导出 |

### 3.6 排障与审计

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| Plugin Registration | 68 万 | 注册/改插件步骤 | `dv_pluginreg` | ✅ | `plugin-troubleshooting` |
| Plugin Trace Viewer | 61 万 | 读跟踪日志 | `dv_diag` trace/detail | ✅ | 同上 |
| Audit Center | 15 万 | 审计检索 | `dv_audit` query | ✅ | `audit-investigation` |
| Audit Explorer | 8.5 万 | 单条记录时间线 | `dv_audit` history | ✅ | 同上 |
| Audit History Extractor | — | 导出审计轨迹 | `dv_audit` + CSV | ✅ | 同上 |
| Audit History Rollback | — | 按审计回滚字段 | `dv_write` plan-batch（人工确认） | 🟡 | 只到"出计划"，不自动执行 |

### 3.7 其他

| 工具 | 下载 | 典型动作 | 原语 | 判定 | 说明 |
| --- | --- | --- | --- | --- | --- |
| NN Relationship manager | 27 万 | 建/删 N:N 关系 | `plan-create-relationship` n:n | 🟡 | 能建，不能删关系 |
| Scripts Finder | 21 万 | 找某脚本被哪些表单引用 | forms formxml 搜索 | 🟡 | 不是索引，逐表读 formxml |
| User Settings Utility | 26 万 | 批量改用户个人设置 | `dv_query` usersettings | 🟡 | 可读；代改他人个人设置风险高，不推荐 |
| Bulk Workflow Execution | — | 批量跑工作流 | `dv_invoke` | ✗ | 会批量触发业务逻辑和通知，应由业务方在 UI 决策 |
| Portal / Power Pages 系列 | — | 门户配置 | 无 | ✗ | 完全不同的 API 面 |
| Access Team 模板管理 | — | 配访问团队模板 | 无 | ✗ | 无原语 |

## 4. 新增的九个技能

| 技能 | 对应工具 | 为什么值得 | 主要原语 | 明确不做 |
| --- | --- | --- | --- | --- |
| `d365-agent-bulk-edit` | Bulk Data Updater、Bulk Delete、Record Counter | 每天都在发生，误操作代价最高，最需要"先计数再执行"的纪律 | `dv_query` count/sample、`dv_write` plan-batch、`dv_delete` plan-filter | 删除不可回滚；计算列/汇总列不能写 |
| `d365-agent-query-analysis` | FetchXML Builder、FetchXml Tester、Record Counter | 所有讨论的前提是"有多少条、长什么样"，且视图口径必须跑原视图 | `dv_query` query/fetchxml/group/count/view | 单次 500 行上限；导出是 CSV |
| `d365-agent-plugin-troubleshooting` | Plugin Registration、Plugin Trace Viewer | "保存了没反应"是最常见的求助，判定顺序能省掉大量猜测 | `dv_pluginreg`、`dv_diag`、`dv_job`、`dv_org` | 不能上传程序集；不能改组织跟踪设置 |
| `d365-agent-solution-release` | Solution Transfer、Components Mover、异步导入 | 发布是高风险重复流程，预演 + 作业跟踪 + 按实体发布能挡住大部分事故 | `dv_assess`、`dv_solution`、`dv_diff`、`dv_job` | 导出非托管包；不能删托管解决方案 |
| `d365-agent-security-review` | Role Editor、Compare Security Roles、Access Checker、Users/Team/Role Report | 权限问题回答错代价极高，且需要"读现状 → 再改" | `dv_security`、`dv_access`、`dv_fieldsecurity` | 不能模拟他人登录；不能新建 profile |
| `d365-agent-field-usage` | Attribute Usage Inspector、Attribute Manager、Clone Field Definitions | 改名/改必填前不知道谁引用就会打断表单和流程 | `dv_metadata_read`、`dv_metadata_write`、`dv_workflow`、`dv_pluginreg` | 不能删列、改类型、改 schema name |
| `d365-agent-metadata-docs` | Metadata Document Generator、ERD Creator、Metadata Browser | 交付/交接的刚需，且纯只读最安全 | `dv_metadata_read` 全资源 | 不产 Office 文件；不渲染 UI |
| `d365-agent-audit-investigation` | Audit Center、Audit Explorer、Audit History Extractor | 争议与误改排查必须给出证据链，而不是猜 | `dv_audit`、`dv_access`、`dv_write`（回滚计划） | 删除/合并的审计不能回滚；无回收站 |
| `d365-agent-webresource-maintenance` | WebResources Manager | 共享脚本改坏的爆炸半径大，备份与发布纪律最值钱 | `dv_webresource`、`dv_metadata_read` forms | 不能删除/重命名资源；读不到 ribbon diff |

九个技能都是双层文件：`SKILL.md`（中文）+ `SKILL.en.md`（英文），正文统一五段：适用场景 / 前置检查 / 步骤 / 成功校验 / 失败与回滚，末尾附「参数」。

## 5. 落选的两类，以及为什么不硬做

**第一类：原语缺口。** ribbon diff、sitemap、图表/仪表板、自动编号、备用键、解决方案分层、程序集上传/下载、回收站恢复——这些在平台 API 上都是独立的消息族，插件目前没有对应工具。技能里能做的最有价值的事，是**明确写出"这一步请去 UI，本插件不支持"**，而不是发明一个看似可行的替代路径。用户拿到"不能做 + 正确去处"，比拿到一个半错的方案强。

**第二类：不该由 agent 做。** 批量执行工作流、删除托管解决方案、代改他人个人设置、批量触发通知——这些动作的业务后果由人承担，agent 只应提供预览和清单。这类工具即使原语能覆盖，也不做成自动技能。

## 6. 维护约定

- 新增技能：在 `skills/` 下建目录并放 `SKILL.md`（+ `SKILL.en.md`），加载器会自动发现，不需要改代码。
- 每个技能必须写清「不能做什么」。评审时先看这一节，再看步骤。
- 原语升级后（例如将来支持删除列、支持 ribbon diff），对应技能的边界段落要同步改，否则技能会开始说假话。
- 与既有技能的边界：结构对比 → `metadata-compare`；记录搬迁 → `migration`；单条写操作 → `changes`；本文件新增的九个技能各自只负责自己那一类。
