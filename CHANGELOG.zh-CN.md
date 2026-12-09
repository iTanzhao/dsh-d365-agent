[English](CHANGELOG.md) · **简体中文**

# 变更记录

## 0.6.7 — 2026-12-09

### 修复

- 0.6.6 的 npm 包里 `package.json`、`index.js`、`tools/write.js`、`README.md` 带了 UTF-8 BOM。DSH 用 `JSON.parse`
  校验安装包，BOM 会让它直接抛 `SyntaxError: Unexpected token '\uFEFF' ... is not valid JSON`，所以 0.6.6
  根本装不上。0.6.7 已清除 BOM。

### 新增

- `test/encoding.test.js`：任何会被打进包的文件以 `EF BB BF` 开头时测试失败，并复查
  `package.json` 以 `{` 开头且能 `JSON.parse`。

### 说明

- 请装 0.6.7，不要装 0.6.6。0.6.6 在 registry 上不可修改，用
  `npm deprecate dsh-d365-agent@0.6.6 "Contains a UTF-8 BOM; install 0.6.7"` 标记废弃。

## 0.6.6 — 2026-12-09

### 新增

- `dv_write` 的 `plan-batch` 支持 `executeNow=true`：完整预览放在同一张确认卡上，批准即执行。迁移不再为每个计划付"计划确认 + 执行确认"两次；卡片、内容哈希校验与一次性占用都还是 `execute` 那条路径，拒绝时计划保持待执行。
- 计划在距过期 60 秒内被批准时自动续期一次，不再在占用阶段因过期失败。只改 `expiresAt`，哈希按同一份载荷重算，所以批准的仍然是执行的内容。
- 批量执行结果里列出本次新建记录的 id（最多 20 条，带主属性值），下一步写入不用再去搜自己刚建的行。
- `dv_metadata_read` 补齐托管改动前必问的两件事：`resource=dependencies`（`component=table:x`、`column:t.c`、
  `webresource:名称`）用 `RetrieveDependenciesForDelete` 报出"删之前要先处理谁"；表与列的返回带 `customizable` /
  `managed`；`resource=custom_apis expand=params` 一并列出每个 API 的请求参数与响应属性。
- `dv_solution` 补上发布者与补丁：`publishers`、`create-publisher`、`create-patch`（`CloneAsPatch`，校验"版本必须高于父方案"）
  与 `promote`（`DeleteAndPromote`）；`components resolve=true` 现在能通过父表把列也解析成名字。
- `dv_metadata_write` 支持备用键（`plan-create-key` / `plan-delete-key`）与自定义 API（`plan-create-custom-api`，含请求参数、
  响应属性与可选的插件类型）。
- `dv_form` 支持新增 tab / 分区（`add-tab` / `add-section`）：克隆一个真实结构再改名，单元格天然合法，不用开设计器。
- `dv_view action=update` 接受 `filter` / `orderby`，直接改写视图 FetchXML 的根表过滤与排序（`eq/ne/gt/ge/lt/le`、
  `and`/`or`、`null`）；关联 `link-entity` 上的过滤条件不会被覆盖。
- `dv_query action=group` 接受 `fields` 与 `aggregate`（`count`、`sum:列`、`avg:列`、`min:列`、`max:列`），
  "每个状态每个负责人各多少"一次调用出结果，不用按组值逐个查。

### 修复

- 经 `dv_write` 写 `solutions` / `publishers` 现在要求 `solution.write`；仅有 `data.write` 不再能打补丁或改方案的归属。
- `dv_query action=group` 的 `aggregate` 也接受单个字符串（`aggregate="count"` 不再被按字符拆成"不支持的聚合：c"）。
- 按"表是什么"而不是"怎么访问"加闸门：对 `workflow`、工作流族元数据与 Web 资源的写入现在要求
  `workflow.write` / `webresource.write`，插件注册表要求 `plugin.write`——通用写工具不能再拿 `data.write` 直接改。
- `dv_env save` / `remove` 与设置页所有保存改为同一把锁下的"重读-修改-写回"，并发保存不会再恢复刚被撤销的权限。
- 发布权限在第一次写入前检查：表单、视图、Web 资源与标签修改先要 `solution.write`，不再改完才报"没权限"。
- `dv_metadata_read` 的 `entities` 不再在行上限处静默截断：元数据不分页，结果不完整时明确说明。
- 被截断的分页不再给出会跳过被丢行的"下一页"链接。
- 视图列编辑同时写 `layoutxml` 与 `fetchxml`（只写一个时该列显示为空）。
- 审计读取在组织拒绝 `changedata` 列时降级，且旧值/新值不再截到 60 字符。
- 导入按引号感知的方式计数行（引号内换行不再拆行）。
- `dv_activity` 列表改用 `activitypointers`（单数集合名在部分组织返回 404）。
- 计划页的按钮文字不再换行：状态改成徽标，计划 id 截短、完整值留在悬停提示里，时间去掉年份和 ISO 的 `T`。
  行内操作改成 26px 图标按钮（眼睛=查看、⊘=作废、✓=标记已核对），文案挪进 `title`/`aria-label`，列宽不再随
  语言或字号变化；设置弹窗宽度下表格也能读。"查看"改为页内详情面板（环境、类型、时间、将要写入的
  内容、执行结果、原始 JSON），不再是浏览器 prompt 里的一坨 JSON。
- `dv_metadata_read resource=custom_apis` / `sitemaps` 不再要求 `entity`（两者都是组织级/固定集合）；
  `customapi` 的步骤列改用真实列名 `allowedcustomprocessingsteptype`——此前选的是不存在的 `allowedsteptype`，必然 400。
- `dv_workflow action=show` 不再抛 `SHOW_SELECT is not defined`：show 需要的列提成常量，id 与名字两条路径共用。
- 集合名解析不再被一次 400 拖垮：`EntityDefinitions` 拒绝 `$filter` 的环境按"这条路查不到"处理（继续找工作区），
  `webresourceset` 这类以 `set` 结尾的集合名会回推 `webresource`，不再直接报 400。
- `dv_query` 的 `$select` 允许 `_<lookup>_value` 阴影列（按列的类型判断），对普通列仍拒绝并提示真实列名。
- `dv_metadata_read resource=option_sets` 把 cast 放在集合上再取 `OptionSet`；元数据没带选项时回退 `stringmaps`，
  输出里注明来源与语言，不再只回一个 `LogicalName`。
- `dv_solution components` 的类型名补全，并新增 `resolve=true` 解析组件名（表/视图/表单/Web 资源/流程/插件/角色/应用）；
  没有独立主键的组件（如列、选项）保留 GUID，未识别类型显示 `类型 <n>`，不臆造名称。
- 表名查不到时直说表名：`Collection name 'lvo_approvalsteps_' has no entity set` 取代原来继承来的
  「query parameter is not supported」400 —— 那条把「表不存在」误报成了参数问题，还把唯一的线索脱敏了。
- 列名不存在时给出候选而不是脱敏 400：写操作在发请求前先用元数据核对 values 的键（`unknown-column`），服务端回的
  `Could not find a property named …` 也转成「可能是：…」并附最近的逻辑名/架构名。不改写拼写 —— 两种拼写都合法 ——
  只给建议。
- `dv_metadata_read resource=entities` 支持 `startswith(LogicalName,'…')`（以及 `contains` / `endswith`，可作用于
  `EntitySetName` / `SchemaName`）：先读出表清单再本地过滤，所以「这张表存不存在」一次调用就能答；该模式不会作为
  query 参数发出去（有些部署不认）。
- `dv_metadata_read resource=attributes` 现在认 `attribute=`（以前只认 `name=`，于是把整表列全量返回还被截断）：
  一列一个请求，写错时回答真实候选。

## 0.6.5 — 2026-12-06

### 修复

- 批量结果按请求归属、不再按位置假设：每个 `$batch` 子请求带稳定 `Content-ID`。服务端回显时就按 id 映射；没有回显时，
  段数、段结构与每段的 `@odata.context` 必须与请求顺序一致。缺段、多段、重复、重排、坏段任一出现，整块标 `unknown`
  并提示"先核对再重试"，不再猜测成功。
- 文档里的批量默认值改为 `onError=abort`（代码本来就是）。
- 新增测试覆盖乱序、重复、多余、缺失与上下文不匹配的子响应。

## 0.6.4 — 2026-12-06

### 修复

- 技能与 README 改成工具的真实契约：视图口径是 `dv_query action=query view=…`，批量写默认 `onError=abort`，托管包
  导出用 `managed=true`，回滚说明讲清楚"重新导入能带回什么、带不回什么"。
- `dv_solution action=import` 在服务返回 `ImportJobId` 时把它带出来，并提示用 `dv_job action=get` 跟进；README
  不再写不存在的 `set-permission`、`upload-assembly`、`restore` 动作。
- 安全审查技能写明工具"能回答/不能回答"的边界：直接角色与 `AccessRights` 掩码可以，团队继承与访问来源归因不行。

## 0.6.2 (alpha) — 2026-12-05

### 变更

- 添加本地技能现在会把选中的 `.md` **复制**到 `<数据目录>/skills/`，移除删掉的就是这份复制；你选择的原文件不会被改动。这样移除不会误删插件目录外的文件，重新添加同一文件也不会再报"技能 id 已存在"。

## 0.6.0 (alpha) — 2026-12-05

### 安全加固（来自独立审计）

- `dv_write` 的 `associate`/`disassociate` 此前只检查 `relationship` 非空；`../contacts(<guid>)#` 会被 URL 解析器归一化成对另一条记录的 `DELETE`。现在关系名按 OData 标识符校验，网关也会拒绝任何含 `..`、`#`、反斜杠或百分号编码分隔符的请求路径。
- `dv_metadata_write` 的列名（`plan-update-attribute`、`plan-add-options`、`plan-delete-attribute`）同样先校验再进入 OData 键字面量。
- 删除环境时一并删除已保存的权限；重建同名 key 不会静默恢复权限。
- 「测试连接」会先过 Dataverse URL 白名单，手改 `config.json` 无法把 token 发到别处。
- 审计 `limit` 收敛到 1–500，负数不再返回空的 200。

### 计划状态如实记录

- 先认领计划、再做零匹配检查，并发「作废」不会被覆盖成「已执行」。
- `partial` 成为正式状态：部分失败的计划不再记成 `executed`。
- 中止后未发送的记录/关系标记为 `skipped`，不再谎报「结果未知」。

### 计划防篡改

- 计划 hash 纳入 `expiresAt`；带 `finishedAt` 的计划即使被改回 `pending` 也会被拒绝。

### 修复

- `metadata-write execute` 的能力校验移到确认卡之前，不再「先让人批准、再报没权限」。
- `metadata-write execute` 按计划自身的表检查安全实体类别，而不是调用方传的 `entity`。
- `assertRecordKey`/`assertEntityName`/`assertIdentifier` 抛出真正的 `DvError`，提示能到达模型。
- 设置页「移除技能」会真正删除上传的技能文件（此前只改 `config.skills.added`）。
- 补齐计划状态与 `role.admin` 的客户端文案；README 更正密钥解析顺序。
- 批量中止后未发送的操作补 `skipped` 结果，调用方能逐条汇报。

## 0.5.3 (alpha) — 2026-12-05

### 插件图标

- 新增 `icon.svg`（36×36 视框、透明底、单色「D」），双路接入：`package.json` 顶层 `icon` 字段（优先）与 `./icon` 导出，并都纳入 `files`。DSH 的插件列表、插件市场与设置页会读取该图标；此前该行只有一个占位方块。

## 0.5.2 (alpha) — 2026-12-05

### 插件列表元数据

- 新增 `locale/en.json` 与 `locale/zh.json`，通过 `meta.title` / `meta.description` 提供插件标题与一行简介，并在 `exports` 中导出 `./locale/*.json`。DSH 的插件管理与设置页无需启用插件即可读到这两个字段；此前列表行只有名字、没有简介。

## 0.5.1 (alpha) — 2026-12-05

### 二次审查发现的问题修复

- **按条件删除又能生成计划了。** `dv_delete action=plan-filter` 只抽样 `min(10, count)` 个 id，却把"本页不满"当成"取数不完整"拒绝执行，匹配超过 10 条就永远建不了计划。现在抽样是显式的：样本少一页是预期行为，计划里记真实的匹配数。
- **按条件删除不再因缺少上下文失败。** 执行路径调用 `confirm(ctx, …)` 时没传 `ctx`，解析实体集也没导入 `resolveEntitySet`。
- **安全配置表必须 `security.write`。** 对 `systemusers`、`roles`、`fieldpermissions`、`teams`、`businessunits`、`fieldsecurityprofiles` 的 create/update/upsert 之前只要 `data.write`，这正是"给自己开闸"的捷径。网关按路径再做一次同样的检查，绕过工具层也拦得住。
- **集合名以集合为准，不再靠单数猜测。** `resolveEntitySet` 以前先接受"去掉结尾 s 的逻辑名"，再问集合名。现在顺序是：精确逻辑名 → 集合名；只有"单数命中的表其集合名恰好等于输入"时才接受。缓存键带上组织 URL，改环境 URL 后不会在 TTL 内继续用旧组织的元数据。
- **审批卡展示实际写入内容。** 写操作卡最多列 10 条记录/关系（并说明总数），单条写计划在设置页能看到载荷，计划详情带执行结果；已完成计划保留在计划列表里，让"逐条结果去设置页看"这句提示成立。
- **`onError=abort` 真的中止。** 记录批量失败后同一计划里的关系写入不再继续；`$batch` 响应段数不足时整块标记为 `unknown`（而不是"HTTP 0"），并按失败参与中止判断。

## 0.5.0 (alpha) — 2026-12-05

### 加固与读侧体验

- **写请求 401 不再自动重放**：只有 GET/HEAD 会在刷新令牌后重试；写请求报 `auth-expired`，并提示请求可能已到达服务端，避免把 create 重复执行一遍。
- **错误保留服务端原文**：失败时附带 `detail`（平台消息，最多 8 KB），不再只剩 300 字一行。
- **批量结果按请求对号入座**：`$batch` 返回段数与请求数不一致时，对不上的行一律记 `unknown`，不再错位到别的记录上。
- **读工具默认紧凑**：元数据、查询、审计列表默认只显示前 10 行与总数，`detail: "full"` 才全量返回。
- **读不到就说"未知"**：`dv_env check` 与 `dv_whoami` 区分"角色读取失败"和"没有角色"，并提示应用用户缺读取权限。
- **计划文件会清理**：设置页加载时删除 7 天前、或每环境超过最新 200 条的待执行计划；`executing`/`unknown` 的计划永不删除。
- **统一的批量策略**：分块大小按 inline → config → environment 决定，不再三处写死 50。
- **注册清单**：工具注册被包装，重名立即失败，注册结果挂在 `runtime.toolManifest`；能力映射测试保证清单、`TOOL_CAPABILITIES`、`CAPABILITIES` 三方一致。

### Web 资源沙箱预览

- `dv_webresource action=preview` 为 HTML 类型的 Web 资源生成只读预览文件：资源在 `sandbox="allow-scripts"` 的 iframe 中运行（opaque origin，绝不带 `allow-same-origin`），CSP 禁止一切外部请求、表单提交、弹窗与顶层跳转；上限 256 KB、仅 HTML、每次预览都需确认、不上传也不发布。
- 这是"预览"，不是聊天内渲染：DSH 只渲染助手文本，而"在聊天里执行组织里的 HTML"正是这个能力拒绝做的事。


## 0.4.6 (alpha) — 2026-12-04

- **记录与关系放进同一个计划。** `dv_write action=plan-batch` 现在可以同时收 `records` 与 `links`（[{action, id, relationship, targetEntity, targetId, entity?}]，上限 1000）；同一个确认、同一个原子认领执行。安全类关系仍要求 `security.write`。
- **技能操作改成图标。** 技能表用带 title 的启停/移除图标按钮，本地文件选择器移到页面顶部。
- **元数据优先按 key 查。** 先试 `EntityDefinitions(LogicalName='x')`，失败再退回 `$filter`，并对集合名做单数推导（`accounts` → `account`），平台拒绝 metadata `$filter` 时也能解析。
- **新增中英方法论文档：边问边改，把一次交付写成技能。** `docs/writing-skills-by-interview.md` / `.zh-CN.md` 讲怎么用真实环境提问、把每个回答变成可检查的规则，附可抄的提示词。

## 0.4.5 (alpha) — 2026-12-04

### 代码审查后的加固

- **批量结果不再靠位置猜。** 多段响应的段数与请求条数不一致时，整块按「结果未知」处理并记审计，不按位置映射；因 `onError: "abort"` 未发送的行也标记为「未知」，不再写成「跳过」。
- **单条写入也走计划。** create / update / upsert / associate / disassociate 会先生成短期计划，确认卡写明计划 id 与摘要，执行前原子认领并记账——和批量一样的「批准的就是冻结载荷」；载荷被截断时批准的是计划本身，执行前可在设置页查看完整载荷。
- **config.json 保存串行化。** 锁文件（超过 10 秒视为陈旧）让整文件写入排队，两个设置操作不会互相覆盖环境/策略/技能改动。
- **环境 key 规范化。** 读写时统一小写，`findEnv` 也按小写查找，`Dev` 与 `dev` 是同一个环境；环境变量名派生用同一个 key。
- **分页链接必须是本环境的数据路径。** 只接受配置环境的 `/api/data/v9.x/` 下链接，且不允许锚点与内嵌凭据。
- **换密钥立即失效旧 token。** token 指纹包含密钥摘要，新密钥下一次调用就生效，不必等旧 token 过期。
- **技能正文上限 64KB**，超长会截断并标注，避免单个技能吃掉提示词窗口。
- **直连保护明确为启发式**，不是安全边界。

### 质量

- 40 个测试通过；新增：分页链接守卫、配置锁、环境 key 归一化、密钥轮换、批量分段不一致。

## 0.4.4（alpha）— 2026-12-04

### 吞吐：更少的往返、更少的输出

- **计划写入与删除改走 `$batch`。** `dv_write action=execute` 与 `dv_delete` 的两条删除路径，把每一行作为**独立请求**放进一次 multipart 批量（每块 50 条、遇 429 退避、不进 change set），不再逐条 HTTP。逐条结果语义不变；`onError: "abort"` 现在是「失败所在块之后不再发送」，确认卡已写明。
- **默认只回摘要。** 批量写入与按 id 删除的输出改成「一行计数 + 最多 10 条失败行 + 计划指针」；`detail: "full"` 才逐行打印。一次 1,000 条写入不再把 1,000 行表格灌进对话。
- **令牌请求单飞。** 同一环境冷缓存下的并发调用共享一次 `client_credentials` 请求，不再并发抢发 N 次。
- **元数据查询按 TTL 缓存。** 实体集名、主键、entity info 缓存 5 分钟（最多 500 条），并在元数据写入、移除环境时失效；`dv_query` 的列核对与 `sample` 复用同一批缓存。

### 质量

- 35 个测试通过，覆盖 multipart 批量解析、逐段状态映射与令牌单飞。

## 0.4.3（alpha）— 2026-12-04

### 写入语义、分页与能力诚实

- **`update` 不能再创建记录。** `dv_write action=update` 发送 `If-Match: *`，记录不存在时返回 `record-not-found`，而不是悄悄 upsert 后仍报「已更新」；`action=upsert` 改用平台原生的按键 PATCH，并说明平台实际是创建还是更新。
- **`upsert` 报真实结果。** 旧实现 GET 后 POST，即使平台新建的记录没有采用请求里的键，也照样打印该键；原生 PATCH 使用 URL 里的键。
- **移除环境就真的移除了。** `dv_env action=remove` 现在遵守确认（取消则环境保留），确认后清除本机凭据、失效缓存 token、作废该环境的待执行计划——与设置页删除一致。
- **导入未确认就报未知。** 步骤没有返回作业 id、或作业超时仍未结束，流水线以 `import-pending` 停止并给出 importId，不再继续报「导入完成」。
- **分页不再假装完整。** `getPage` 保留续页链接，并说明本页被本次上限截掉了多少行；`dv_delete` 条件匹配与 CSV 导出改为追页，读不全就拒绝或明确标注；JSON 截断说明省略了多少字符，且截断部分不在「下一页」里。
- **`dv_diff` 比较不了就报错。** 只忽略「这张表没有该类型」的 400/404；限流、超时、5xx 一律报「比较不完整」。
- **实体集由元数据解析。** `opportunity → opportunities` 现在可行：一次 `EntityDefinitions` 查询并缓存，不再靠加 `s` 猜；`dv_query`/`dv_write`/`dv_delete`/`dv_access`/`dv_attachment`/`dv_import export` 全部改用它。
- **`role.admin` 成为正式操作类。** `dv_security` 的读取原本请求一个不存在的类；第 16 个操作类已进矩阵，默认关闭。
- **现在能删列和删表了。** `dv_metadata_write` 增加 `plan-delete-attribute` 与 `plan-delete-entity`（仍是计划 → 确认 → 执行）；删除后整体发布（`PublishAllXml`），因为按实体限定的发布指向的表已经不存在。
- **显示名按你的语言返回。** `dv_metadata_read` 依次按 `D365_AGENT_DISPLAY_LANGUAGE`、`displayLanguage`、1033 解析 `DisplayName`/`Label`，不再永远给英文；选项集的值也一并处理。
- **未知列在请求发出前就被点名。** `dv_query` 用表的元数据核对 `$select`，未知列报 `column-not-found` 并列出名字；文件/图片列提示改用 `dv_attachment`。
- **`sample` 返回能读的列。** 不传 `select` 时给主键加少量列，而不是表的全部几十列（note 表专门取 `subject/notetext/filename/mimetype/createdon`）。
- **`read_page` 覆盖大列表。** `dv_metadata_read`、`dv_job list`、`dv_diag trace` 都接受上一页返回的链接继续翻页；链接仍由网关校验是否属于该环境。

### 质量

- 31 个测试通过，含实体集元数据解析与缓存用例。

## 0.4.2（alpha）— 2026-12-04

### 技能：社区目录与面向使用者的指南

- **新增 `other_skills/` 目录**：社区技能是仓库里的扁平 `<id>.md` 文件，经 PR 贡献；合并即批准，随下一个版本发布。一个技能一个文件，评审只看一个 diff。
- **优先级改为 本地 > 社区 > 内置**：同 `name` 的本地文件可以覆盖社区或内置技能，团队改流程不必 fork 项目；设置页会显示每个技能的来源。
- **新增编写指南**：`docs/adding-skills.zh-CN.md`（英文版 `docs/adding-skills.md`），含文件结构、技能可放的四处位置、质量清单、社区 PR 流程、私有技能放法与排障；`other_skills/README.md` 与 `_template.md` 给贡献者起点。
- 加载器会跳过 `other_skills/` 里的模板（`_*.md`）与英文对照（`*.en.md`）。

## 0.4.1（alpha）— 2026-12-04

### 安全与可靠性修复

- **按条件删除补上确认。** `dv_delete action=execute` 现在和按 id 删除一样弹确认卡：计划 id、载荷摘要、环境、筛选条件、**当前**匹配数与样例 id；确认后复算，超出上限中止而不是照删。
- **安全类关联不能再借 `data.write` 蒙混。** `dv_write action=associate` 命中 `systemuserroles_association`、`teamroles_association`、`systemuserprofiles_association`、`teamprofiles_association`、`teammembership_association` 时必须另有 `security.write`，确认卡写明它属于安全配置；网关按请求路径同样兜底，对任何调用者生效。
- **计划单次执行、崩溃安全。** `claimPlan` 先加锁、锁内重读计划、重验状态/过期/环境/摘要，再落 `executing`；批量写、条件删、元数据、CSV 导入、解决方案加组件全部改用它。执行中途崩溃留下 `unknown`，不会被悄悄重跑；人可在设置页核对后标记已核对。
- **作废与执行的竞态关闭。** 两者都走计划锁：先到先得，后到者收到明确原因；已过期的计划仍然可以作废。
- **分页不会带走 token。** `@odata.nextLink` 只在指向当前环境的 `/api/` 根时才会跟随，且不允许链接里带凭据。

### 审批透明度

- 确认卡带载荷的 `sha256` 摘要，预览被截断时明确提示；设置页可以查看计划的真实载荷（批量写 200 条 / 删除 500 个 id），并能对中断的计划写备注后标记已核对，备注进审计。

### 质量

- 测试 28 项全过；`plans.test.js` 覆盖单次认领、篡改检测、过期、作废与执行互斥、关系与链接守卫。

## 0.4.0（alpha）— 2026-12-04

### 新增技能

- 9 个新内置技能，全部按「适用场景 / 前置检查 / 步骤 / 成功校验 / 失败与回滚」五段撰写，中英双语成对：
  `d365-agent-bulk-edit`、`d365-agent-query-analysis`、`d365-agent-plugin-troubleshooting`、`d365-agent-solution-release`、`d365-agent-security-review`、`d365-agent-field-usage`、`d365-agent-metadata-docs`、`d365-agent-audit-investigation`、`d365-agent-webresource-maintenance`。
- 每个技能都写明原语做不到的步骤（ribbon diff、删列、自动编号、程序集上传、回收站等），指到 UI 或解决方案，不给绕路方案。

### 质量与修复

- 技能加载器改为扫描 `skills/` 下的目录（`bundledSkillDirs()`），新增内置技能不再需要改代码；目录里没有 `SKILL.md` 会被忽略。
- 新测试：内置技能 id 唯一、description 长度在可路由区间、英文镜像必须成对存在。
- 测试 21 项全过（core 9 / tools 1 / confirm 4 / auth 3 / compare 4）。

## 0.3.0（alpha）— 2026-12-04

### 新增原语

- `dv_form`：主窗体 FormXml 的加字段 / 删字段 / 改显示名，默认发布。
- `dv_diff`：两个环境的表、列（类型/必填/长度）、选项集值、视图列对照，只回差异。
- `dv_assess`：解决方案导入预演——读包、按目标元数据核对，列出会新建/会覆盖/会缺依赖/未核对的部分，不导入任何东西。
- `dv_fieldsecurity`：字段安全配置文件与列级权限（list / check / grant / revoke / assign）。
- `dv_chart`、`dv_dashboard`、`dv_sitemap`：图表、仪表板、站点地图与模型驱动应用的只读查看。
- `dv_activity`、`dv_queue`：任务/电话/预约/邮件与队列、队列项。
- `dv_translate`：按语言读写本地化显示名并发布。
- `dv_query` 支持分页（`maxpagesize` + 「下一页」游标）；`dv_solution` 增加只读的组件清单。

### 质量与修复

- 修复「待执行计划」「审计」标签页的 HTTP 400：GET 路由未声明 `requestBody`，宿主通道直接拒绝。
- 技能管理：列表、启停、添加、上传、更新、删除；上传走浏览器读文件文本再提交，写动作要求同源请求并记审计。
- 计划-确认-执行统一 10 分钟过期、与环境、内容 hash 绑定；写操作一律先计划。
- 测试 21 项全过；工具 34 个。

## 0.2.0 — 2026-12-04

- 连接测试修复：`organization` 不再写 `$select`（`version`、`urlname` 在真实组织上会 400），版本改用 `RetrieveVersion`。
- `dv_delete` 支持按条件删除：`plan-filter` 预览 + `execute` 复算后分批删，上限可配。
- 配置页：删除环境时清理凭据、取消待执行计划、失效 token；环境行操作图标化。
- 数据目录支持 `D365_AGENT_HOME` 与 DSH profile 目录；环境变量名大小写不敏感。

## 0.1.0 — 2026-12-04

- 初版：`dv_env`、`dv_query`、`dv_write`、`dv_delete`、`dv_access`、`dv_state`、`dv_whoami`、`dv_search`、`dv_org`、`dv_webresource`、`dv_attachment`、`dv_metadata_read`、`dv_metadata_write`、`dv_solution`、`dv_security`、`dv_invoke`、`dv_duplicate`、`dv_job`、`dv_diag`、`dv_audit`、`dv_view`、`dv_workflow`、`dv_pluginreg`、`dv_import`。
- 一条受控网关、计划-确认-执行、按环境授予操作类、三个内置 Markdown 技能。
