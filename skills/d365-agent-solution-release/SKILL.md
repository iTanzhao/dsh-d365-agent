---
name: d365-agent-solution-release
description: "把一个环境的定制搬到另一个环境：导入预演、导出、导入、检查导入作业、按实体发布并抽样验证。适用于 dev→sit→uat→prod 的解决方案发布与回归确认。"
---

# 解决方案发布

本技能只管解决方案包的搬运、导入与发布；搬业务记录不用本技能，走 `d365-agent-migration`。

## 适用场景

- 定制（表、列、表单、视图、Web 资源、插件步骤、工作流）要从一个环境推到下一个环境。
- 发版前要预演：目标环境缺哪些表/列、有哪些依赖没带过去。
- 导入跑了一半失败，需要看作业错误、补依赖再重试。
- 导入成功后要按实体发布并抽样验证。

## 前置检查

1. 两端都 `dv_env` 连通性检查 + `dv_whoami`，确认 source / target 没弄反（这是最贵的错误）。
2. `dv_solution` `action=list` / `action=show` `solution=<唯一名>`：确认版本号、是否托管、发布者前缀。
3. `dv_solution` `action=components` `solution=<唯一名>`：组件齐不齐，有没有漏加的表/列（加组件是 `plan-add-components`，每条要 type + id）。
4. `dv_assess` `action=plan` `solution=<唯一名>` `source=<dev>` `target=<sit>`：这是按 MetadataId 的结构预演，能告诉你目标环境缺哪些表和列。它不是 Solution Checker，不预测数据错误、不检查流程逻辑——这点必须跟用户讲清楚。
5. 目标环境是否已存在同版本旧包：重导入会覆盖未托管层，先确认有没有人手工改过目标环境。

## 步骤

1. 结构差异（按需）：`dv_diff` `action=compare` `source=<dev>` `target=<sit>` `entity=<逗号分隔的表>`，看列类型/必填/长度/选项值漂移。目标是"包能干净落地"，不是"两边完全一样"。
2. 导出：`dv_solution` `action=export` `solution=<唯一名>` `file=<路径>.zip`。默认导出**非托管**包；加 `managed=true` 导出托管包（托管包只会落到目标环境的托管层）。导出需要 `solution.write` 能力。
3. 导入：`dv_solution` `action=import` `file=<路径>.zip` `overwrite=false`。`overwrite=true` 会覆盖目标环境的未托管自定义，默认不要开，除非用户明确要求且有备份。
4. 跟作业：导入是异步提交，工具会把响应里的 `ImportJobId` 带回来（响应没带时先用 `dv_job action=list type=203 state=all` 找最近一条）；再用 `dv_job action=get id=<ImportJobId>` 看结果，失败读 `error` 文本。
5. 发布会话里的"发布"：`dv_solution` `action=publish` `entities=["account","new_x"]` 按实体精确发布；`publishAll=true` 是全环境全量发布，只在用户明确要求时用。
6. 验证：`dv_diff` 复查结构；`dv_query` 抽样关键表可读；`dv_metadata_read` 复读新列、新视图、新表单是否到位。

## 成功校验

- 导入作业状态 `succeeded`，且 `dv_solution` `action=show` 在目标环境显示预期版本。
- 关键表/列/视图/Web 资源存在，且 `dv_metadata_read` 读到的类型与源环境一致。
- 抽样记录可读写；至少一条新列在查询里能返回非空值（若有数据迁移）。
- 发布范围覆盖了改动所在实体，否则用户端看不到变化。

## 失败与回滚

- 导入失败常见三类：缺依赖（另一个解决方案没先装）、缺选项值（值不在目标环境选项集里）、托管层冲突。按 job 的 `error` 定位，补依赖后重试；不要用 `overwrite=true` 硬盖。
- 16MB 上限：超过就在 UI 导入，本插件会直接拒绝。
- 回滚：重新导入上一版 zip 只能把**旧包内的意图内容**带回去；它不会删除后来新增的组件，也不会恢复数据或被覆盖的手工改动。真正回滚需要人工清理新增组件并另行恢复数据；托管解决方案本插件不能删除，只能由人来做。
- 发布是全环境可见动作：执行前必须说明影响范围（哪些实体、哪些用户会立刻看到）。
- 导入会覆盖未托管自定义，且覆盖后目标环境的手工改动无法找回；这是把 `overwrite` 默认设为 false 的原因。

## 参数

`source`、`target`、解决方案唯一名、目标 zip 路径、版本号、是否允许 `overwrite`、要发布的实体清单、导入后需要抽样的表。
