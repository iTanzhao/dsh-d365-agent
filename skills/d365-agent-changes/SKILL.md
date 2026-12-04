---
name: d365-agent-changes
description: "在 Dataverse 里做变更的通用流程：先读结构、再计划、确认后执行、发布并验证。适用于加字段/改显示名/加选项值/改视图/改权限/删记录等所有写操作。"
---

# Dataverse 变更流程

按顺序做，不要跳步。写操作永远走「准备 → 确认 → 执行 → 验证」。

## 1. 先读，再改

1. `dv_whoami` 确认身份、组织和权限范围；身份不对就先停。
2. `dv_metadata_read` 读目标结构（resource=entities/attributes/views/forms/option_sets）。
3. 只在真正需要时再读记录（`dv_query`），并且先用 `dv_query action=count` 估影响面。

## 2. 计划与确认

- 结构变更：`dv_metadata_write action=plan-*` 生成计划 → 把计划内容和影响讲给用户 → 用户批准后 `action=execute`。
- 记录写入：`dv_write`（单条会弹确认；批量先 `action=plan-batch`，再 `execute`）。
- 删除：`dv_delete`。先查清引用（`dv_metadata_read resource=relationships`），说明级联会按关系设置自动删除子记录；按条件删要走 `plan-filter` 预览（匹配数 + 样例 id）再执行。
- 权限：`dv_security` 无确认读，有确认写。

## 3. 执行后必须验证

- 结构：重读一次 `dv_metadata_read`，确认新列/选项/视图列存在。
- 记录：用 `dv_query` 抽样 3–5 条确认值正确；批量后核对目标条数。
- 发布：默认发布限定实体（`dv_solution action=publish`），不要无理由 PublishAllXml。

## 4. 常见坑

- 新列不会自动出现在表单/视图上，需要另外加；视图列可用 `plan-view-columns`。
- 选项值写入后普通用户无法改；全局选项集继承的列不能追加本地值。
- 删除记录前确认没有流程/插件依赖；大范围删除先 count。
- 元数据计划 10 分钟内有效，过期重新准备；计划 hash 与执行环境绑定，不能跨环境复用。
- 表单 XML 不在本插件 v1 范围内，改表单请在 UI 里做。
