---
name: d365-agent-migration
description: "把业务记录从一个环境搬到另一个环境（dev→sit→uat→prod）：先核对结构差异，再按批迁移并抽样验证。适用于基础数据、配置表、样例数据搬运。"
---

# 跨环境记录迁移

先对齐结构，再搬数据；永远不要一上来就写目标库。

## 1. 两端的准备

1. `dv_env action=check` 确认源与目标都可连；`dv_whoami` 看两端身份与角色。
2. 结构对照（可配 `d365-agent-metadata-compare` skill）：同名实体、同名列、选项集值一致。
3. 目标端缺失的列/选项先补齐（`dv_metadata_write`），否则迁移会失败或静默丢数据。

## 2. 选数据

- 用 `dv_query action=query select=...`，只选需要的列；先 `action=count` 确认规模。
- 默认排除：`createdon`、`modifiedon`、`createdby`、`modifiedby`、`*_base` 等审计与计算列。
- 保留主键 GUID 时，目标已有同 GUID 会按**主键冲突**报错（没有自动覆盖/跳过策略）：要覆盖改用 `action=upsert`，要跳过就先把已存在的 id 剔出批次，并在计划里写明。

## 3. 分批写入

1. `dv_write action=plan-batch`，每批 ≤ 1000 条；大字段/超长文本注意单条大小。
2. 计划里会显示前几条预览；向用户确认批次数量、已存在 id 的处理方式、lookup 缺失策略。
3. `action=execute` 执行；**默认 `onError=abort`（遇错即停）**，需要逐条跑完时显式传 `onError=continue`，最后核对成功/失败数。
4. 父-子记录不要乱序：先父后子；金额/汇总字段可能被重算，迁移后验证。

## 4. 验证

- 目标端 `action=count` 与源端对比（至少抽 3–5 条逐字段比对）。
- 有业务校验/插件时，注意写操作可能触发同步插件，产生额外效果。
- 多对多关系（N:N）本插件不迁移，需在 UI 或另行处理。
