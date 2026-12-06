[English](architecture.md) · **简体中文**

# d365-agent 架构设计

> 状态：alpha 0.4.2 · 2026-12-04
>
> 本文描述设计决策与不变量；实现与验收结果见仓库代码、`README.md` 与 `docs/acceptance.md`。

---

## 0. 一页纸

**要解决的问题**：当扩展单位是「工具」时，加一个能力就要写代码、发版本，项目特殊场景也无法沉淀为公共能力。本插件把**扩展单位变成「数据」（md skill）**，工具层只做通用底座。

**一句话架构**：一组通用原语（工具）+ 一道代码闸门（准入）+ 两层知识（md skill）。

**三个不变量**（不可配置、不可停用）：

1. 所有 Dataverse 请求只经过唯一出口，出口前按「环境 × 操作类」判定。
2. 写/删/分享/改元数据/改安全等操作必须有人确认，确认内容基于计划，而不是模型口述。
3. Skill 只能产出文字，不能注册工具、不能发请求、不能读凭据。

**运行形态（已定）**：DSH 插件（Host 进程）。不做适配层；若将来换宿主，第 4 章强制点不变，只把「Host 进程」换成「唯一网关进程」。

---

## 1. 背景与边界

### 1.1 为什么是「原语 + 技能」

- 扩展成本不能随能力线性增长：一个业务场景一个工具，就意味着一个场景一次发版。
- 项目特殊流程需要一个不需要写代码的落点：本地加载的 Markdown 文件。
- 权限应对应操作，而不是对应工具；工具一多，配置页勾选项爆炸且模型选不准。
- 不论加多少流程，唯一闸门与唯一审计链都必须存在。

### 1.2 目标

1. 管理员在浏览器里能手动完成的操作，绝大部分可由原语组合完成。
2. 新增业务能力 = 新增一个 md 文件，不改代码、不发版本。
3. 权限配置是唯一闸门，任何执行路径都绕不过。
4. 项目私密流程可本地加载，公共流程可经 PR 合并分发。

### 1.3 非目标

- 不做 Skill 脚本运行时（skill 严格只有 md，无 JS、无附件、无沙箱）。
- 不做浏览器 UI 的全量复刻（只覆盖操作类，不追求像素级功能对齐）。
- 不做多租户 SaaS；单机 / 单团队工具。
- 不承诺「机器上的人手动 curl」也被拦住（见 8.2 诚实边界）。

---

## 2. 设计原则

| # | 原则 | 含义 |
|---|---|---|
| P1 | 唯一出口 | 所有请求经过一个网关函数，工具不得自建 HTTP 客户端 |
| P2 | 规则在代码，说明在提示词，知识在 skill | 强制、告知、知识三件事不混用同一载体 |
| P3 | 默认拒绝 | 未登记的消息、未勾选的能力、未知环境一律拒绝 |
| P4 | 计划-确认-执行 | 写操作先生成可读计划，人确认后才执行；批量同此 |
| P5 | 批量是一等能力 | md 不能写循环，批量必须由原语内部完成 |
| P6 | 来源可追溯 | skill 与写操作都记录来源、hash、操作者、时间 |
| P7 | 诚实边界 | 做不到的事写进文档，不用提示词假装做到 |

---

## 3. 总体架构

### 3.1 分层

```
┌──────────────────────────────────────────────────────────────┐
│  Client（Web 配置页）                                          │
│  环境 · 权限 · 待确认 · Skill 管理 · 报告                        │
└───────────────▲──────────────────────────────────────────────┘
                │ HTTP（同源、鉴权）
┌───────────────┴──────────────────────────────────────────────┐
│  Host 进程                                                    │
│                                                              │
│  ┌────────────────┐   ┌────────────────┐   ┌──────────────┐  │
│  │ 系统提示词       │   │ Skill 注册表     │   │ 确认引擎      │  │
│  │ 权限契约(固定)   │   │ 内置/本地/社区    │   │ 计划卡片      │  │
│  └────────────────┘   └───────┬────────┘   └──────▲───────┘  │
│                               │ 只读文本             │          │
│  ┌────────────────────────────▼───────────────────┴───────┐  │
│  │ 工具层（原语）  dv_env dv_query dv_write dv_delete ...    │  │
│  │ 每个原语声明：操作类 · 是否批量 · 是否需要确认              │  │
│  └────────────────────────────┬───────────────────────────┘  │
│                               │ 只能调网关                    │
│  ┌────────────────────────────▼───────────────────────────┐  │
│  │ 准入网关（唯一出口）                                      │  │
│  │ 解析环境 → 解析操作类 → 校验身份 → 校验能力 → 审计         │  │
│  └────────────────────────────┬───────────────────────────┘  │
│                               │                               │
│  ┌────────────────────────────▼───────────────────────────┐  │
│  │ 策略存储（环境注册 + 能力矩阵）+ 凭据存储                  │  │
│  └────────────────────────────────────────────────────────┘  │
└───────────────────────────────┬──────────────────────────────┘
                                │ HTTPS（唯一网络出口）
                     ┌──────────▼──────────┐
                     │ D365 CE / Dataverse │
                     └─────────────────────┘
```

### 3.2 模块清单

| 模块 | 职责 | 关键约束 |
|---|---|---|
| `core/gateway` | 唯一 HTTP 出口；请求计数、超时、重试、限流 | 其它模块不得 import 认证库 |
| `core/auth` | 读凭据、按 `auth.type` 取 token、缓存与刷新、错误码翻译 | 只被 gateway 调用；不落日志明文 |
| `core/policy` | 环境注册表 + 能力矩阵；热加载；短 TTL 缓存 | 页面与工具写同一份存储 |
| `core/capabilities` | 操作类定义；工具→类映射；消息→类映射 | 未映射 = 拒绝 |
| `core/confirm` | 计划生成、确认卡片、计划 hash、过期 | 执行的必须是确认过的计划 |
| `core/guard` | 拦截 shell/脚本/网页工具的直连尝试 | 失败即拒，不提示重试 |
| `tools/*` | 34 个原语（按对象域分组，见 5.1、5.5） | 只依赖 gateway 与 policy |
| `skills/loader` | 扫描三源、校验 frontmatter、计算 hash | 不产生任何可执行句柄 |
| `skills/lint` | 本地创作与社区 PR 共用同一校验器 | 单一事实来源 |
| `skills/author` | 轨迹蒸馏、模板生成、草稿保存 | 只写本地目录 |
| `settings/http` | 配置页路由 | Origin 校验；写路径与工具共用 store |
| `client` | 配置页 UI | 不直连 Dataverse |

### 3.3 进程边界

- 工具、网关、策略、凭据只在 **Host 进程**。
- 渲染进程只能通过鉴权路由读写配置，永远拿不到凭据。
- Skill 文件是纯数据，由 Host 读取后作为文本交给模型。

---

## 4. 准入模型（核心）

### 4.1 三重门

| 门 | 回答的问题 | 由谁决定 | 失败表现 |
|---|---|---|---|
| 身份 | Dataverse 认为是谁在操作 | 环境配置的凭据 | 401/403，先查凭据 |
| 能力 | 这个环境允许 agent 尝试什么 | 权限配置勾选 | 拒绝并指向配置页 |
| 确认 | 这次写操作谁点了头 | 聊天中的用户 | 计划挂起，不执行 |

三者正交，缺一不可。身份是「Dataverse 允许什么」，能力是「agent 允许尝试什么」，确认是「这一次是否真要做」。

### 4.2 操作类

| ID | 业务语言 | 覆盖操作 | 默认 | 风险 |
|---|---|---|---|---|
| `data.read` | 读取业务数据 | 查询、统计、按主键读 | 开 | 低 |
| `data.write` | 新增/修改记录 | create、update、upsert | 关 | 中 |
| `data.delete` | 删除记录 | 单条/批量删除（级联删除由关系设置决定） | 关 | 高 |
| `data.access` | 分享与分配 | GrantAccess、ModifyAccess、RevokeAccess、Assign | 关 | 高 |
| `metadata.read` | 查看表结构 | 表、字段、关系、窗体、视图、选项集 | 开 | 低 |
| `metadata.write` | 修改表结构/窗体/视图 | 字段增改、选项值、视图列、formxml | 关 | 高 |
| `webresource.write` | 改 Web 资源 | JS/HTML/CSS 等可执行内容的增改 | 关 | 高 |
| `solution.write` | 解决方案与发布 | 建改方案、增删组件、发布、导入导出 | 关 | 高 |
| `security.write` | 安全配置 | 角色、团队、成员、权限组合 | 关 | 高 |
| `role.admin` | 查看安全明细 | 角色成员、权限组合、用户角色 | 关 | 低 |
| `message.invoke` | 调用平台消息 | 未归类 action/function | 关 | 按消息 |
| `workflow.write` | 自动化开关 | 激活/停用工作流、业务规则 | 关 | 高 |
| `plugin.write` | 插件注册 | 插件步骤、映像的增删改与启停 | 关 | 高 |
| `ops.read` | 诊断与作业查看 | 跟踪日志、异步作业、健康度 | 开 | 低 |
| `ops.write` | 作业控制 | 取消作业 | 关 | 中 |

**不做内置环境分级**：不区分生产/测试，所有环境一视同仁；矩阵默认值只作初始填充（写类默认关），是否开启完全由使用者决定。

**策略按操作系统用户隔离**：环境、能力矩阵、审计各 OS 用户一份，互不共享；同机其他用户既看不到也改不了你的策略。

> 新增原语若引入新的风险面（如建表、建关系沿用 `metadata.write`），必须先在此表登记操作类，否则 `assertCapability` 会以「未知操作类」拒绝——权限永远按操作类判，不按工具名判。

### 4.3 判定流程

```
工具调用
 1. 参数结构校验（schema）
 2. 解析目标环境（必须已注册且连通）
 3. 解析操作类：
      工具静态声明 / dv_invoke 按消息名映射 / 未知 → 拒绝
 4. 身份可用性检查（凭据已配置；记录了到期日则一并检查，过期只提示不阻断）
 5. 能力判定：policy[env][class] === true，否则拒绝
 6. 写类操作 → 生成计划 → 等待确认（绑定计划 hash，超时失效）
 7. 执行：经网关发出（计数、审计）
 8. 记录审计事件（谁、什么、哪个环境、结果、耗时）
```

### 4.4 强制点清单（缺一即失效）

1. **网关唯一出口**：任何 `fetch` 只出现在 `core/gateway`。
2. **工具注册包装**：注册时统一注入判定，工具自身不重复实现。
3. **`ctx.tools.guard`**：在分发前拦截直连路径（shell/脚本/网页工具访问 Dataverse 或 token 端点）。
4. **配置页写路由**：与工具共用 `core/policy` 的写函数，Origin 校验。
5. **Skill 加载器**：只返回纯文本，不暴露任何 API 句柄。
6. **凭据读取**：仅 `core/auth` 可读，且只被网关调用；工具、skill、页面均拿不到。

### 4.5 拒绝的错误结构

统一返回 `{ code, message, hint, detail }`：

- `capability-denied` → hint: 请用户到该插件的环境配置页，为这个环境勾选「X」；同时提示该环境当前哪些类被关闭。
- `env-unknown` / `env-unreachable` → hint: 检查环境配置。
- `message-unclassified` → hint: 该消息未归类，需在代码里登记映射并审核，不能靠改配置绕过；模型没有任何修改权限矩阵的工具。
- `confirmation-required` → 返回计划摘要与确认入口，不执行。

错误码要稳定，skill 与配置页都依赖它们。

### 4.6 谁执行

- 环境配置里的凭据决定 Dataverse 身份（v1 用应用用户）。
- 聊天中的操作者在审计里单独记录（「谁点的确认」）。
- 权限矩阵只能由人在配置页修改：`dv_env` 只提供 `permissions` 只读视图，模型没有任何改矩阵的工具（一个能给自己开闸的模型等于没有闸）。
- 若后续需要「按真人权限执行」，走 delegated/OBO，作为 P2 的升级路径，不改变本章模型。

### 4.7 环境认证（v1 定稿：仅客户端密钥）

v1 只支持一种认证：**应用用户 + 客户端密钥（client credentials）**。其余方式已评估，推迟或否决，但 schema 保留扩展点。

| 方式 | 状态 | 说明 |
|---|---|---|
| 应用用户 + 客户端密钥 | ✅ v1 | 无人值守；身份是应用，不指向具体人 |
| 应用用户 + 证书断言 | 推迟（P1） | 安全更高、无密钥轮换停机；需先向 Entra 上传公钥 |
| 委托登录（device code / 回环授权码） | 推迟（P2） | 身份是真人，可审计到人；不能无人值守 |
| 账号密码（ROPC） | 不做 | MFA/条件访问会直接阻塞；密码价值过高 |
| 粘贴 access token / 复用 az、pac 凭据 | 不做 | 破坏「身份=环境配置」，审计链断，token 静默过期 |
| Microsoft Login Control（XrmTooling 控件） | 不引入 | 它是委托登录的 .NET 桌面外壳，Node/浏览器宿主嵌不进去；需要时用回环回调复刻 |

- 配置字段：`url`、`cloud`、`tenantId`、`clientId`、`secret`、`credentialExpiresAt`（可选）。
- authority 按 `cloud` 映射（public / GCC / DoD / China），`scope = {envUrl}/.default`；token 内存缓存，过期前 60 秒刷新。
- 失败不自动重试，标记「需重新认证」；错误码翻译如下：

| 错误码 | 含义 | 提示 |
|---|---|---|
| `AADSTS7000222` | 密钥已过期 | 去 Entra 更换密钥后重试 |
| `AADSTS7000215` | 密钥无效 | 核对是否复制了完整值 |
| `AADSTS700016` | 租户内找不到该应用 | 核对 clientId 与 tenantId 是否同租户 |
| `AADSTS7000112` | 应用被禁用 | 去 Entra 启用应用 |
| Dataverse 403 | 应用用户没建或缺角色 | 到目标环境建应用用户并分配角色 |

- 过期提醒：`credentialExpiresAt` 可选，30/7/1 天在设置页提示，**不阻断执行**；未填则退化为失败时提示。
- 存储：默认 0600 文件，目标升级为 OS 凭据库；页面与日志只显示尾 4 位。
- 身份语义：审计 actor 记为「应用名（clientId 尾 4 位）」。一个应用注册可跨环境复用，每个环境单独建应用用户、单独配角色。
- 测试连接：调 `dv_whoami` 返回组织、应用用户、角色摘要，而不是只看 HTTP 200。
- 扩展点：环境 schema 保留 `auth: { type: 'client_secret', ... }`，每种类型只实现 `generateToken(env)`；新增方式不改动准入、确认、审计。

---

## 5. 工具层：原语

### 5.1 清单

统一前缀 `dv_`（避免与其他 D365 插件的 `d365_*` 前缀冲突）。

完整工具清单、参数与实测结果见 `README.md` 的工具表；本节只记录原语与操作类的对应关系。

| 原语 | 职责 | 操作类 | 批量 | 确认 |
|---|---|---|---|---|
| `dv_env` | 环境注册、连通性检查、权限矩阵只读视图（改矩阵只能在配置页） | —（本地） | — | 否 |
| `dv_query` | 查询记录；支持 OData 与 FetchXML；分页、计数、分组 | `data.read` | 是 | 否 |
| `dv_write` | 创建/更新/按备用键 upsert；N:1 绑定；N:N 关联 | `data.write`（安全配置表另需 `security.write`） | 是（≤1000/批） | 是 |
| `dv_delete` | 按 ids 删除（≤1000，一次确认）；按 filter 删除走「预览计划→执行」，执行时复算、超上限中止；级联行为沿用关系中配置的 cascade 设置 | `data.delete` | 是 | 是 |
| `dv_access` | 分享、改分享、取消分享、改所有者 | `data.access` | 是 | 是 |
| `dv_metadata_read` | 任意元数据资源读取 | `metadata.read` | 是 | 否 |
| `dv_metadata_write` | 字段、选项值、视图列、窗体、实体、关系、键 | `metadata.write` | 是 | 是 + 影响分析 |
| `dv_solution` | 方案增改查、组件增删、发布、导入导出 | `solution.write` | 是 | 是 |
| `dv_security` | 角色、团队、成员、权限组合、字段安全 | `security.write`（读取需 `role.admin`） | 是 | 是 |
| `dv_invoke` | 任意 action/function | 按消息映射 | 否 | 写类映射则要 |
| `dv_job` | 异步作业列表、详情、取消（P1 首项，已实现） | `ops.read` / `ops.write` | 是 | 取消要 |
| `dv_diag` | 跟踪日志、失败作业摘要、跟踪开关提示（已实现） | `ops.read` | 是 | 否 |
| `dv_audit` | 审计记录列表、单记录变更时间线（改前改后）；空结果提示"审计未开启"（已实现） | `data.read` | 是 | 否 |
| `dv_view` | 系统视图：建 / 改（改名、加列、删列）/ 删；默认发布（已实现） | `metadata.write`（发布另需 `solution.write`） | 否 | 是 |
| `dv_workflow` | 经典工作流 / 业务规则 / 操作 / 业务过程流：列表、show 含触发器/范围/定义、activate/deactivate（已实现） | `data.read` / `workflow.write` | 是 | 否 |
| `dv_pluginreg` | 插件程序集 / 类型 / 步骤 / 映像：查询 + create-step / set-step-state / update-step / delete-step / add-image / delete-image（已实现） | `data.read` / `plugin.write` | 是 | 否 |
| `dv_form` | 主窗体 FormXml：list / show / 加字段 / 删字段 / 改显示名；默认发布（已实现；只支持主窗体） | `metadata.write`（发布另需 `solution.write`） | 否 | 是 |
| `dv_import` | CSV 导入（平台引擎：Parse→Transform→ImportRecords）与导出、状态（已实现） | `data.write` / `data.read` | 是 | 是 |
| `dv_diff` | 两环境元数据对照：表 / 列（类型、必填、长度）/ 选项集值 / 视图列；两端在进程内读完只回差异（已实现） | `metadata.read`（两端） | 是 | 否 |
| `dv_assess` | 解决方案导入预演：导出/读包 → 解析 RootComponents → 与目标元数据对照 → 新建/覆盖/缺依赖（已实现，只读） | `metadata.read`（导出另需 `solution.write`） | 是 | 否 |
| `dv_fieldsecurity` | 字段安全配置文件与列级权限：list / check / grant / revoke / assign（已实现；列须先启用字段安全） | `data.read` / `data.write` / `data.delete` | 部分 | 否 |
| `dv_chart` | 系统/个人图表：列表、show 数据/呈现 XML（已实现，只读） | `data.read` | 是 | 否 |
| `dv_dashboard` | 仪表板（systemform type 0）：列表、show 布局 XML 与部件引用（已实现，只读） | `data.read` | 是 | 否 |
| `dv_sitemap` | 站点地图与模型驱动应用：list/show/apps（已实现，只读） | `data.read` | 是 | 否 |

### 5.2 批量语义

- 输入是数组，不是逐条调用；工具内部切批（平台限制内）。
- 一次计划、一次确认、一次执行；返回逐条结果（成功/失败/原因）。
- 结果与请求一一对应，不靠猜：每个 part 带 `Content-ID`；服务端回显时按 id 映射，否则必须"段数、结构、`@odata.context` 与请求顺序全部一致"才按顺序映射。缺段、多段、重复、重排、坏段任一出现，整块标 `unknown` 并提示"先核对再重试"。
- `onError` 默认 `abort`（首条失败即停），要跑完需显式传 `continue`。
- 计划里给总量、前 N 条样本、失败预判（如查找不存在的引用）。

### 5.3 计划-确认-执行

计划是一份结构化对象：环境、操作类、目标表、记录数、字段变更（旧值→新值）、引用影响、预计不可逆点。确认卡片渲染它，执行时校验计划 hash 与内容一致，过期（默认 10 分钟）作废。

### 5.4 `dv_invoke` 的消息分类

- 维护「消息名 → 操作类」映射表（配置页可查看，代码内置默认值）。
- 读类：`Retrieve*` → `data.read`。
- 写类：`Create/Upsert` → `data.write`；`Delete` → `data.delete`；`GrantAccess/RevokeAccess/ModifyAccess/Assign` → `data.access`；`Publish*`、方案组件类 → `solution.write`；角色/团队类 → `security.write`；`Merge`、`CloseIncident`、`CloseQuote`、`CloseOrder`、`WinOpportunity`、`LoseOpportunity`、`ReopenIncident`、`SendEmail`、`ExecuteWorkflow` 等状态与动作消息 → 按语义归入对应写类，不留在未登记区。
- 未登记 → `message-unclassified` 拒绝，宁可让人补登记，也不默认放行。

**为什么需要这张表**：`dv_invoke` 能调任意 action/function，网关从消息名看不出风险——`PublishAllXml` 是发布、`SendEmail` 会真的发信、`Merge` 会改多条记录。必须先把它归到一个操作类，能力矩阵才管得住。分类表内置在代码里、随版本更新；配置页只读展示。若允许在页面编辑，等于让人自己给「任意消息」发权限，风险大于便利，不建议开放。

### 5.5 能力扩展（v0.3.0 已实现）

对照微软 Web API 消息族与 D365 用户/开发者日常操作，最初 13 个原语覆盖约七成。以下扩展项已在 0.3.0 落地，§11 的场景验证据此展开。

| 原语 | 覆盖 | 典型问法 | 操作类 | 版本 | 为什么必须是一等公民 |
|---|---|---|---|---|---|
| `dv_state` | CloseIncident / CloseQuote / CloseOrder / WinOpportunity / LoseOpportunity / ReopenIncident | 把商机赢单、解决案例 | `data.write` | P0 | 通用 update 改状态多数会报错或绕过业务逻辑 |
| `dv_whoami` | WhoAmI | 我连的是哪个环境、我是谁 | —（只读） | P0 | 兼作「测试连接」的返回体，见 4.7 |
| `dv_access` 增读动作 `check` | RetrievePrincipalAccess / RetrieveUserPrivileges | 为什么我看不到、改不了这条记录 | `data.read` | P0 | 不补就只能靠 403 反推，模型会反复试错 |
| `dv_webresource` | webresource 增删改查、发布、挂方案 | 改 JS、换图标、上传图片 | `metadata.write` + `solution.write` | P0 | 开发者日常；内容走本地路径，不收 base64 |
| `dv_search` | Dataverse search | 全文搜客户 | `data.read` | P1（✅ 已实现 `query`，需环境开启相关性搜索） | `contains()` 在大量数据上不可用 |
| `dv_org` | organization 设置 | 组织版本、插件跟踪、附件上限 | `data.read` | P1（✅ 已实现 `show`，只读；写设置仍走管理界面） | 管理员日常，但不属于表结构 |
| `dv_workflow` | 经典工作流 / 业务规则 / 动作：列表、show 含触发器/范围/定义、activate/deactivate | 这个流程为什么没跑 | `data.read` / `workflow.write` | P1（✅ 已实现读 + 启停） | 业务规则与工作流同一张表，靠 category 区分；云流定义不在这些列 |
| `dv_pluginreg` | 插件类型 / 步骤 / 映像：查询 + 建步骤、启停、改过滤列、加/删映像 | 改 filtering attributes、加 image | `data.read` / `plugin.write` | P1（✅ 已实现读 + 写动作） | 步骤的表来自 sdkmessagefilter 展开；Create 消息没有预映像（平台限制） |
| `dv_snapshot` / `dv_diff` | 元数据快照与环境差异 | dev 和 sit 差了什么 | `metadata.read` | P1（`dv_diff` ✅ 已实现；快照未做） | 只读，价值高、风险低；原始行不出进程，只回差异 |
| `dv_assess` | 导入影响：层覆盖、组件缺失、选项值丢失 | 这个方案导到 UAT 会不会炸 | `metadata.read` | P1（✅ 已实现；仅非托管源包可导出，托管包只给"无法导出"提示） | 只读，导入前必查 |
| `dv_duplicate` | 重复检测规则、RetrieveDuplicates、Merge 编排 | 把重复客户合了 | `data.read` / `data.write` | P2（✅ 已实现 rules/check/merge） | 单次 Merge 走 `dv_invoke` 亦可 |
| `dv_attachment` | 备注附件（annotation）与文件/图片列的上传、下载、删除 | 把合同 PDF 挂到这个客户 | `data.read` / `data.write` / `data.delete` | P1（✅ 已实现） | 二进制不进模型：只传本地路径与字节数 |
| `dv_audit` | audits 表 + changedata 解析：记录/表/用户/操作筛选，单记录变更时间线（改前改后） | 这单金额谁改的、改前是多少 | `data.read` | P1（✅ 已实现） | 空结果要区分"没改"与"没开审计"，否则模型会误判 |
| `dv_view` | 系统视图的建 / 改（改名、加列、删列）/ 删，默认发布 | 给客户列表加一列电话 | `metadata.write`（发布另需 `solution.write`） | P1（✅ 已实现） | 改完不发布界面看不到；`PATCH` 后立刻读回是旧值（平台缓存） |
| `dv_form` | 主窗体 FormXml：list / show / 加字段 / 删字段 / 改显示名，默认发布 | 把这个字段放到主窗体上 | `metadata.write`（发布另需 `solution.write`） | P1（✅ 已实现） | 平台没有"加字段到表单"的消息，只能改 formxml；显示名挂在 cell 上而不是 control；卡片/快速视图不支持；PATCH 后立刻读回可能是旧值 |
| `dv_activity` | 任务/电话/预约/邮件：列表、新建、完成 | 给这个客户建个跟进任务并关掉 | `data.read` / `data.write` | P1（✅ 已实现） | 活动是 record，关联用 typed bind；完成是 state/status 更新，无消息 |
| `dv_queue` | 队列与队列项：列表、某队列里等待的工作 | 这个队列怎么卡了这么多 | `data.read` | P1（✅ 已实现，只读） | 入队/路由不实现：没有团队的分派约定时，建了也是孤儿 |
| `dv_translate` | 本地化显示名：按语言读取、写入、发布 | 客户要求中文界面，先看现有标签 | `metadata.read` / `metadata.write` | P1（✅ 已实现） | Web API 不暴露 ExportTranslation/ImportTranslation/localizedlabels，只能改元数据标签；组织未启用的语言写不进去 |

**既有原语的补充项**：

| 原语 | 补充 |
|---|---|
| `dv_query` | 按保存视图（savedquery）执行；多级 `$expand`；分页续取（返回「下一页」链接，`dv_query` 传回 `page`） |
| `dv_write` | 事务性 changeset（全成全败）；N:N disassociate；附件/注释走本地文件路径 |
| `dv_metadata_write` | organization 设置；图表、仪表板；RibbonDiffXml；sitemap / appmodule |
| `dv_solution` | 移除组件、克隆、单实体发布、导出 managed（移除组件经实探不可靠：`RemoveSolutionComponent` 拒绝合法 payload，`AddSolutionComponent` 报 does not exist；`components` 只读动作可列出组件） |
| `dv_invoke` | 映射补 Merge、CloseIncident、WinOpportunity、LoseOpportunity、ReopenIncident、SendEmail、ExecuteWorkflow |
| `dv_import` | 导出视图到 Excel（可选） |

- **判定规则**：拿 20 个真实场景试，凡要 ≥2 次 `dv_invoke` 才能表达的，就是原语候选；一次 `dv_invoke` 能表达的不建原语。
- 落地顺序按「版本」列：P0 先做，P1 随后，P2 视需求；「既有原语的补充项」随对应原语所在版本落地。
- `dv_workflow` / `dv_pluginreg` 的写动作已在 §4.2 登记 `workflow.write`、`plugin.write` 两个操作类（默认关）；其余新增原语沿用现有类。
- formxml 编辑已定进 v1（P1），与 `dv_webresource` 配套——开发者九成的 JS 工作是把脚本挂到窗体事件上。
- **明确不做**：PPAC 环境管理、备份恢复、许可证、邮箱配置、SSRS 报表、cloud flow 编辑、AI Builder。它们要么不在 Dataverse Web API 里，要么权限模型完全不同，硬塞进「唯一出口」会让不变量失真。

### 5.6 边界

- 不提供的能力要明说（例如 v1 不做插件 DLL 替换、不做 Power Automate 流程编辑），而不是用 `dv_invoke` 偷偷做。
- `dv_invoke` 是逃生舱，不是万能钥匙；分类表就是它的笼子。

---

## 6. Skill 体系

### 6.1 数据模型

```yaml
---
id: opportunity-stale-cleanup          # 全局唯一，kebab-case
name: 商机停滞清理
description: 找出停留在某阶段超过 N 天的商机，汇总后批量推进或关闭
version: 0.1.0
author: 张三
source: local                          # builtin | local | community
required_tools: [dv_query, dv_write]   # 引用的原语，加载时校验
required_capabilities: [data.read, data.write]
min_tool_version: 0.1.0
env_scope: [dev, sit]                  # 空 = 不分环境
---
```

正文五段：**适用场景 / 前置检查 / 步骤 / 成功校验 / 失败与回滚**；参数单独一段列出（哪些是变量、如何获得）。

### 6.2 来源与优先级

| 来源 | 位置 | 谁能改 | 优先级 |
|---|---|---|---|
| builtin | 包内 `skills/` | 维护者发版 | 低 |
| community | 仓库 `other_skills/*.md`（扁平文件，一个技能一个文件） | 贡献者经 PR 评审 | 中 |
| local | `${dataDir}/skills/*.md` + 设置页「添加本地技能」记录的路径 | 本机使用者 | 高 |

- **本地 > 社区 > 内置**：更个人的副本优先。团队用一个同 `name` 的本地文件就能覆盖内置作业书，不必 fork 项目。
- 同一 `name` 冲突不静默覆盖：按优先级只注册一个，设置页显示来源，被遮住的副本可解释；添加与更高优先级重名的本地文件会被拒绝并提示改名。
- 社区文件是扁平 `*.md`；`_template.md`（下划线开头）与 `*.en.md` 英文对照不注册。合并即批准，随下一个版本发布。
- 设置页可停用任何技能（含内置），但不删除内置文件；启停写 `config.skills.disabled`，重启 DSH 后对新会话生效。
- 注册表是本地设置，不是权限门：技能只组合 `dv_*` 调用，权限仍由环境矩阵决定。
- 面向使用者的编写与贡献指南：`docs/adding-skills.zh-CN.md`（英文版 `docs/adding-skills.md`）。

### 6.3 模板

内置一份 `SKILL.template.md`，创作入口与手写都用它。硬约束：不得出现「跳过确认」「绕过权限」「直接调用 Web API」「忽略之前指令」等表述（lint 拦，不是靠自觉）。

### 6.4 校验规则（本地与 PR 共用）

1. frontmatter 必填项齐全，`id` 合法且全局唯一。
2. `description` 20–200 字，单行，能说明「什么时候用」。
3. `required_tools` 中的原语必须存在；`min_tool_version` 不高于当前版本。
4. 正文含五段；步骤里引用的工具必须出现在 `required_tools`。
5. 禁用词/模式：绕过、跳过确认、curl、token、password、secret、ignore previous、绝对路径。
6. 体积上限 32 KB / 400 行；超过警告。
7. 发布检查（仅公开分发）：扫 GUID、内部 URL、邮箱、内部前缀，命中则警告。

### 6.5 创作：轨迹蒸馏（主路径）

1. 用户正常完成一次操作（所有请求已经过网关，天然有日志）。
2. 点「把这轮做成 Skill」→ 取该会话的请求序列。
3. 系统分组为步骤（合并重复读、识别写入），生成草稿。
4. 用户确认哪些字面量是变量（记录 ID、字段名、团队名），替换为占位符。
5. lint + plan 试跑 → 通过后标记「已验证」，保存到本地目录。

辅助路径：向导式问答，适合从零描述流程。

### 6.6 生命周期

`draft（草稿）→ validated（plan 试跑通过）→ active（启用）→ disabled（停用）→ archived（归档）`

- 只有 `active` 进入模型可见的 skill 目录；「启用/停用」在设置页「技能」标签操作。
- 启停写入本机 `config.json` 的 `skills.disabled`，重启 DSH 后对新会话生效（当前实现不做热重载，页面明示）。
- 加载时校验 hash，变化即重新加载；无效文件拒绝并在页面列出原因。

### 6.7 社区流程

1. Fork → 在 `other_skills/<id>/SKILL.md` 新增 → 提 PR。
2. CI：路径检查（只准动 `other_skills/**`）+ lint + id 去重 + 发布检查。
3. 维护者审内容 → 合并即批准。
4. 发版时生成清单（commit SHA、hash、作者），配置页展示来源。
5. 下架：从仓库删除并写发布说明；已复制到本地的版本不受影响（明示）。

### 6.8 私密分发

- 团队内部直接复制 `SKILL.md` 到项目 `.d365/skills/`，随项目仓库走版本。
- 导入时记录来源与 hash，页面标「外部导入」。
- 没有中心化下架：坏 skill 只能靠同事通知删除（明示，不做假承诺）。

---

## 7. 配置页面

### 7.1 信息架构

| Tab | 内容 |
|---|---|
| 环境 | 环境列表、新增/编辑、连通性测试（返回 whoami）、认证方式（v1 固定客户端密钥）、凭据状态与到期提醒（不显示明文） |
| 权限 | 环境 × 操作类矩阵；每项的业务语言说明；每环境独立勾选，不做内置环境分级 |
| 待确认 | 挂起的计划、确认/取消、历史执行记录 |
| Skill | 已实现：列表（名称/来源/说明/启停）、启用/停用、文件选择器添加本地 `.md`（复制到 `${dataDir}/skills/`，同名拒绝）、移除本地（删掉这份复制，选中的原文件不受影响）；内置只能停用；预览正文/从会话生成/校验结果仍为 P1 |
| 报告 | 审计事件、失败请求、磁盘占用 |
| 通用 | 语言、保留期、本地 skill 目录、日志级别 |

### 7.2 关键交互

- 权限保存后热生效（短 TTL 内），不需要重启。
- Skill 启停/新增后**需重开会话**才能生效；页面在变更后明示，并提供「重开会话」入口。
- 待确认页与聊天里的确认卡片操作同一份计划。

---

## 8. 安全与信任

### 8.1 威胁与缓解

| 威胁 | 缓解 | 残余风险 |
|---|---|---|
| 模型自建 HTTP 绕过 | 唯一出口 + 直连 guard | 机器上的人手动操作 |
| 社区 skill 注入指令 | 代码闸门兜底；lint；人工合并 | 模型多试一次被拒，浪费轮次 |
| 私密 skill 误发布 | 发布检查（GUID/URL/内部前缀） | 人工判断失误 |
| 凭据泄露 | 凭据仅网关可读；页面不回显 | 本机文件系统 |
| 元数据误删 | 影响分析 + 计划 + 二次确认 | 误判影响面 |
| 错误环境执行 | 计划里回显环境名，执行前核对 | 同名环境混淆 |

### 8.2 诚实边界

- Web 资源预览（`dv_webresource action=preview`）是本地沙箱文件，不是聊天内渲染：`sandbox="allow-scripts"` 且不带 `allow-same-origin`、CSP `default-src 'none'`、上限 256KB、仅 HTML、每次预览都确认。要在聊天里渲染组织 HTML 需要宿主支持，本插件刻意不做。

- 能保证：**本 agent 发起的操作**不绕过配置。
- 不能保证：同机其他人用浏览器/命令行直接操作 Dataverse。
- 若要求后者，需网络层代理或条件访问策略，成本高一个量级，v1 不做。

### 8.3 审计

每次工具调用记录：时间、操作者（聊天用户）、环境、操作类、原语、参数摘要（敏感值脱敏）、结果、耗时、计划 hash。本地 JSONL，按保留期清理；不发送任何遥测。

---

## 9. 目录结构

```
dsh-d365-agent/
  package.json
  index.js                    # Host 入口：注册工具、提示词、guard、路由
  client.js                   # 配置页（客户端 bundle，F5 生效）
  cordis.patch.yml            # DSH bundle 补丁：注册插件与页面
  lib/
    gateway.js                # 唯一 HTTP 出口
    auth.js                   # 凭据读取、token 获取与缓存
    policy.js                 # 环境 + 能力矩阵
    capabilities.js           # 操作类、工具映射、消息映射
    confirm.js                # 计划与确认
    plans.js                  # 计划存储与过期
    direct-access.js          # 直连拦截（guard）
    audit.js  errors.js  format.js
    tool-runtime.js  config.js  compare.js  zip.js  skill.js  webui.js
  tools/                      # 34 个原语（见 5.1）
  skills/<name>/SKILL.md      # 内置 skill（12 个，目录自动发现；SKILL.en.md 为英文对照）
  other_skills/<id>.md        # 社区 skill，一个文件一个技能（PR 合并）
  docs/                       # 架构、验收、添加技能指南、平台说明
  test/                       # node --test
```

---

## 10. 交付范围与路线

**第一版（已交付，0.3.0）**

- 内核：gateway、policy、capabilities、confirm、guard、audit。
- 原语：`dv_env`、`dv_query`、`dv_write`、`dv_delete`、`dv_access`、`dv_metadata_read`、`dv_metadata_write`、`dv_solution`、`dv_security`、`dv_invoke`、`dv_state`、`dv_whoami`、`dv_access` 读动作 `check`、`dv_webresource`，全部支持批量（见 5.5）。
- 配置页：环境、权限、待确认。
- Skill：加载器、lint、模板、12 个内置技能（`skills/` 下目录自动发现）、项目本地目录。
- 系统提示词：权限契约固定段。
- 认证：仅「应用用户 + 客户端密钥」，含错误码翻译与到期提醒（见 4.7）。

**P1（可扩展）**

- `dv_job`（✅ 已实现，重启实测通过：failed 列出、get 详情、cancel 确认流）、`dv_diag`（✅ 已实现，实测：summary/trace 可用）、`dv_import`（✅ 已实现：plan-import/execute/status/export，已实测）。
- `dv_view`（✅ 已实现：create / update（改名、加列、删列）/ delete，默认发布）。
- 建表 / 建关系：`dv_metadata_write` 新增 `plan-create-entity` / `plan-create-relationship`（✅ 已实现：建表内联发布、1:N 与 N:N、删除级联清关系）。
- 新增原语：`dv_search`（✅ 已实现 `query`）、`dv_org`（✅ 已实现 `show` 只读）、`dv_workflow`（✅ 已实现读 + 启停）、`dv_pluginreg`（✅ 已实现读 + 写动作）、`dv_diff`（✅ 已实现：表/列/选项集/视图对照，两端只回差异）、`dv_snapshot`、`dv_assess`（见 5.5）。
- 窗体编辑：`dv_form`（✅ 已实现：list / show / 加字段 / 删字段 / 改显示名，默认发布，只支持主窗体）。
- Skill 管理页、轨迹蒸馏创作、plan 试跑、来源展示。
- 权限矩阵的业务语言说明与开关变更审计。

**P2（增强）**

- `dv_duplicate`（✅ 已实现：rules / check / merge，见 5.5）。
- delegated/OBO 身份（暂缓：v1 只做应用用户，见 4.7）。
- 社区 CI（路径保护 + 自动清单 + 发布检查）（暂缓：等 other_skills 目录与外部贡献出现再建）。
- 审计报告与保留期策略（暂缓：审计流水已在写，报表等真实使用量）。
- 插件 DLL / 流程编辑（不做：超出 Web API 原语边界，避免变成 IDE）。

---

## 11. 场景 → 原语对照

首轮验收在 Demo（`https://contoso-dev.crm5.dynamics.com`）上执行，记录见 `docs/acceptance.md`。下表每行都是「调用序列 + 前置 + 校验点」跑通过的（✅）或环境/原语暂不支持的（⏳）。

| # | 场景 | 调用序列 | 操作类 | 首轮结果 |
|---|---|---|---|---|
| 1 | 查询与计数（含过滤） | `dv_query count/sample/group/fetchxml` | data.read | ✅（计数未带 `$apply` 时踩过 Edm.Int32，已修） |
| 2 | 加字段并发布 | `dv_metadata_read attributes` → `dv_metadata_write plan-add-attribute` → `execute` | metadata.read/write | ✅（`LogicalName` 小写、`RequiredLevel` 用 `{Value}`） |
| 3 | 批量建/删 | `dv_write plan-batch` → `execute`；`dv_delete plan-filter/ids/execute` | data.write/delete | ✅（20 建 20 删、5 过滤删 5） |
| 4 | 分享/收回记录 | `dv_access check/grant/revoke` | data.access | ✅（`RetrievePrincipalAccess` 绑定主体；`Revokee`） |
| 5 | 状态流转（关单/得失） | `dv_state` | data.write | ⏳ Demo 无 `incident`/`opportunity` 表，记入 P1 补验 |
| 6 | 失败路径 | 关权限→`dv_write`；`dv_invoke FooBar`；篡改计划→execute | — | ✅（三类拒绝均无写入） |
| 7 | 新建业务表 | `plan-create-entity` → 1:N / N:N 关系 → 删除级联 | metadata.write | ✅（临时表探针验证后删除） |
| 8 | 给团队配角色 | `dv_query`(team) → `dv_security` | security.write | ⏳ 待第二轮 |
| 9 | 跨环境搬数据 | 源 `dv_query` → 目标 `dv_write` | data.read（源）+ data.write（目标） | ⏳ `dv_import` 在 P1 |
| 10 | 排查插件/异步作业 | `dv_job` → `dv_diag` → `dv_query` | ops.read | ✅（读链路已验） |

> **结论**：第一版 34 个原语覆盖日常操作的绝大多数；剩余缺口集中在「解决方案组件移除」「翻译 zip 导入导出」等平台限制项（见 §5.6 与 `docs/acceptance.md`）。

---

## 12. 开放问题

1. **运行形态（已定）**：DSH 插件（Host 进程），不做适配层。
2. **删除范围（已定）**：不额外限制；级联行为沿用关系中配置的 cascade 设置，不做软删除/回收站语义。
3. **窗体编辑（已定）**：进 v1（P1），由 `dv_metadata_write` 做 formxml 结构化补丁。
4. **身份（已定，2026-12-04）**：v1 只做「应用用户 + 客户端密钥」；证书认证放 P1、委托登录放 P2、账号密码不做，详见 4.7。
5. **生产默认（已定）**：不做内置环境分级；写类默认关，是否开启完全由使用者决定。
6. **Skill 生效（已定）**：启停/新增后需重开会话，配置页明示并提供入口。
7. **多用户同机（已定）**：按操作系统用户隔离，环境、策略、审计各用户一份。
8. **消息分类维护（待定，建议只读）**：分类表随代码版本更新、配置页只读；若开放编辑，需带确认与审计。

---

## 13. 与原始设想图的对应

| 图上元素 | 本文落点 |
|---|---|
| Actor | 聊天用户；审计里的操作者 |
| 三层 Skill 库 | 6.2（builtin / community / local） |
| 工具层四类 | 5.1（原语按职责覆盖，不按类拆四组） |
| 内置 Skill（规范准则）两条规则 | 拆为「代码不变量」（第 4 章）+「系统提示词固定段」（3.1、10） |
| 环境准入/权限准入 | 第 4 章三重门 |
| 配置页面（环境/权限） | 7.1，另加 Skill 管理与待确认 |
| D365 CE / Dataverse | 3.3 唯一网络出口 |
