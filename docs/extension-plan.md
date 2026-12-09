# dv_* 基础操作扩展计划（P0 / P1）

状态：草案，未实现。基于 2026-12-09 的现状核对，只列"值得做且与现有安全模型一致"的部分。

## 0. 原则

1. **不加工具，扩 action。** 现有 34 个工具名保持不变；新能力一律做成已有工具的 action
   （`dv_view update`、`dv_form update`、`dv_metadata_write plan-*`、`dv_query group`）。
   唯一新增的"资源"是 `dv_metadata_read resource=dependencies`（只读）。
2. **写入一律 plan → execute。** 每个新写动作都要进计划，计划卡必须写清「改什么 / 影响谁 /
   能不能回」。只读动作不进卡。
3. **不新增能力类。** 依赖查询等只读消息补进 `MESSAGE_CLASS`（`lib/capabilities.js`），
   映射到 `metadata.read`；写动作沿用 `metadata.write` / `solution.write`。
4. **破坏性动作不扩。** 删除解决方案、删除表、删除列维持现状（有，但不加新的破坏面）。

## P0-0 前置：`dv_solution components resolve=true` 的列名解析

现状：列（component type 2）只返回 `root`（父表 id），名字为空；实测 20 个组件里
类型 29/10124/10140 也解不出名字。P0-1 的依赖查询要靠"组件名 → id"，这一步必须先通。

设计：
- 对 type 2 的组件，拿 `root` 去 `EntityDefinitions(<root>)/Attributes(<id>)` 读 `LogicalName`；
- 仍解不出的（类型 29/10124/10140）在输出里标 `unresolvedType`，不伪造名字。
- 每组件多一次请求，按 `resolve=true` 时才发生；结果沿用 `dv_solution` 现有的 60 行上限。

测试：纯函数（type → 解析策略表）+ fake 断言请求路径；build 上对 `10193_hotfix` 重跑。

## P0-1 依赖与可定制性预检（`dv_metadata_read`）

动机：改托管层前的唯一必答问题——"这个组件能不能改、改/删会拖走谁"——现在只能靠肉眼。

设计：
- `resource=entities|attributes` 输出行增加 `customizable`（`IsCustomizable` 的 `Value`）
  与 `managed`（`IsManaged`）。这两个属性在逐行元数据里本来就有，只是没 select。
- 新资源 `resource=dependencies`：
  - 入参二选一：`componentType`（数字，1=表、2=列、61=Web 资源…）+ `componentId`；
    或 `component=table:account` / `component=webresource:new_/scripts/x.js`（内部先解析成 id）。
  - 实现：`RetrieveDependenciesForDelete`（POST，只读语义，`metadata.read`）。
  - 输出：`{ dependent: {type,name}, required: {type,name}, dependencyType }` 列表，
    外加一句人话结论：「3 个组件依赖它：2 个视图、1 个表单——删表会一起删，改列名会断」。
- 计划卡：无（只读）。

错误处理：组件名解析失败 → 列候选（复用 `nearestNames`）；消息未分类 → 现有
`message-unclassified` 提示加上建议分类（`metadata.read`）。

测试：fake gateway 断言 POST body；build 实测对一个 Web 资源和一张自定义表各查一次。

风险：`RetrieveDependenciesForDelete` 的语义是"删除前的依赖"，对"改"同样有参考价值但
名字不准——文档与卡面都必须写清楚"这是删除依赖，不是全部引用"。

## P0-2 视图口径编辑（`dv_view action=update`）

动机：能加列删列，但**筛选与排序改不了**，而"改视图口径"是 Maker 里最高频的诉求。

设计：
- 新增入参：`filter` = `[{ attribute, operator, value, andOr }]`，`orderby` = `[{ attribute, descending }]`。
- operator 白名单：`eq ne gt ge lt le like in null not-null between`（`in`/`between` 收数组）。
- 生成/替换 `fetchxml` 的 `<filter>` 与 `<order>`，不动 `layoutxml`；发布沿用现有 scoped publish。
- 校验：列必须存在（复用 `attributeIndex`）、值按列类型转换、`like` 自动补 `%`。

计划卡：`视图「启用中的审批步骤」：筛选 状态 = 启用 且 负责人 = 当前用户；排序 修改时间 ↓`
（同时显示 +列/-列，与现有行为合并成一行）。

测试：新建 `lib/view-fetch.js`（纯函数 `applyFilter`/`applyOrder`/`buildFetchXml`）+ 单测；
fake 断言 `PATCH savedqueries` 的 body；build 上改一条视图 → 读回比对 → 改回去。

风险：嵌套 AND/OR 组是树；一期只支持"顶层 AND + 每组内 OR"，更复杂的结构明确拒绝并提示
`fetchxml` 透传，不做半吊子解析。

## P0-3 表单结构编辑（`dv_form action=update`）

动机：现在只能 add/remove/label 字段；tab/section 是骨架，不动骨架就只能微调小表单。

设计：
- 新增 `op=add-tab`（`label`）、`op=add-section`（`tab?`、`label`、`columns?`）、
  `op=add-field` 增加 `section=`。
- 只操作主表单；**只追加**，不移动、不删除、不改既有结构。
- 层级：`tabs > columns > sections > rows > cells`；新增 tab 自带 1 列 1 分区 1 行。

计划卡：`表单「审批步骤主表单」：+ 标签页「审批信息」/ + 分区「基本信息」(2 列) / + 字段 a、b`。

测试：golden FormXml 样本断言保留原 id、追加层级正确；解析失败整体拒绝（不写半截）。

风险：FormXml 在不同 form type 下差异大 → 一期只允许 append 到最后一个 tab，且 form type
不是 main 时直接拒绝并说明。

## P0-4 聚合与多字段分组（`dv_query action=group`）

设计：
- `field` 支持 `a,b`（多字段分组）。
- 新增 `aggregate`：`count`（默认）、`sum:<col>`、`avg:<col>`、`min:<col>`、`max:<col>`。
- 生成 `$apply groupby((a,b),aggregate($count as count, $sum as sum_<col>…))`；
  非 count 聚合的列用 `<op>_<col>` 命名，输出保留服务端原样（money/decimal 可能是字符串，标注类型）。

测试：断言 `$apply` 字符串；build 上按「状态 × 负责人」双维度分组一次。

## P1-5 备用键（`dv_metadata_write`）

设计：`plan-create-key entity, schemaName, attributes:[…]`、`plan-delete-key entity, schemaName`。

关键行为：建键是异步的（平台后台建唯一索引）→ 计划卡写明「提交后由后台作业建立唯一索引，
用 `dv_job` 跟踪」，execute 结果回传作业 id。

校验：列必须存在；排除不可建索引的类型（memo/file/image/party-list/managed 列）；最多 5 列；
schema 名走现有 `assertSchemaName`。

测试：fake 断言 `EntityDefinitions(<id>)/Keys` 路径；build 实测建 → `dv_job` 查 → 删。

## P1-6 发布者与解决方案补丁（`dv_solution`）

设计：
- `action=create-publisher|update-publisher`（publisher 表，`solution.write`）。
- `action=create-patch solution, version`（`CloneAsPatch`，已在 `MESSAGE_CLASS`）。
- `action=promote solution`（`DeleteAndPromote`，已在 `MESSAGE_CLASS`）。

计划卡：发布者前缀创建后不可改；补丁版本必须高于父版本；promote 之后旧版本被删除（不可回）。

校验：create-patch 只接受托管解决方案，未管理直接拒绝并解释；版本号四段校验。

测试：单测 + build 实测（没有托管解决方案时跳过并记在 PR 描述里）。

## P1-7 自定义 API 参数（`dv_metadata_write`，可延后）

设计：`plan-add-customapi-parameter` / `plan-add-customapi-response`，写
`customapirequestparameter` / `customapiresponseproperty` 两张表；参数类型走现有 `TYPE_MAP`。

不做：创建 custom API 本体（涉及权限、绑定类型、插件联动，留作专项）。

## 明确不做

| 方向 | 原因 |
|---|---|
| 任意 OData `$batch` | 一张卡上 1000 个语义各异的操作，确认退化成盖章；现有"同表同形状"批量已够 |
| 连接引用写 | 属于 Power Platform API 边界，不是 Dataverse 表能闭环的事 |
| 云流创建/编辑 | 定义在 flow definition + 连接边界，Dataverse 侧只能看 |
| 程序集上传 | 等于远程部署代码，应走解决方案 ALM |
| 删除解决方案 / 删除表 | 不可逆，维持"不提供"的现状 |

## 交叉工作

- `lib/capabilities.js`：`RetrieveDependenciesForDelete` → `metadata.read`；补一条单测断言分类。
- `index.js` 第 27 行注释"dv_pluginreg … (read only)"是过时的，顺手改掉。
- 文档：README / README.zh-CN、CHANGELOG 中英各补一段；三个本地 skill
  （approvalengine / release-check / b2b-solution-align）里对应的段落同步。
- 测试基线：每个 P0 至少 1 个纯函数测试 + 1 个 fake-runtime 测试；写操作在 build 环境
  实测后清理（发布过的回滚，建过的删掉）。

## 验收

1. 工具名仍为 34 个；`dv_*-` 前缀与参数风格不变。
2. 所有新写动作走 plan → execute，卡面含影响范围与"能否回"。
3. `node --test` 全绿；build 环境的实测结果（请求与回读）记在 PR 描述里。
4. 没开对应能力类的环境，新动作的拒绝信息与现有风格一致（指出环境 + 操作类）。

## 排期（单人估算）

| 项 | 估时 |
|---|---|
| P0-0 列名解析 | 0.5d |
| P0-1 依赖与可定制性 | 0.5d |
| P0-2 视图筛排 | 0.5d |
| P0-3 表单结构 | 0.5d |
| P0-4 聚合分组 | 0.25d |
| P1-5 备用键 | 0.5d |
| P1-6 发布者/补丁 | 0.5d |
| P1-7 自定义 API 参数 | 0.75d |
