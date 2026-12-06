---
name: d365-agent-bulk-edit
description: "按条件批量改数或批量删除记录：先计数抽样、留旧值快照、分批出计划再执行，并逐条核对失败原因。适用于数据修正、状态回刷、清理测试数据、按条件删除。"
---

# 批量改数与批量删除

本技能处理 20 条以上的同构改动，以及按条件批量删除。一次只改一条记录时不用本技能，走 `d365-agent-changes`。

## 适用场景

- 同一张表、同一批列、同样的改法，要作用于 20 条以上记录。
- 记录集合靠条件筛出来，而不是用户点名给 id。
- 需要先知道规模再决定做不做（服务端计数 + 抽样看形状）。
- 按条件清理数据，并且知道删除不可撤销。

## 前置检查

1. `dv_whoami`：确认环境 key 与身份；批量删除受角色和业务部门范围限制，看不到的记录不会被删。
2. `dv_query` `action=count` + 同一个 `filter`：先拿到精确条数。
3. `dv_query` `action=sample` `top=10`：看真实数据，别只看条数；抽样里出现意料之外的状态值就停下来问。
4. `dv_metadata_read` `resource=attributes` `entity=<表>`：确认目标列类型、必填、是否计算列/汇总列（这两类写入会失败）、选项集取值范围。
5. 改金额、状态、负责人前，`dv_pluginreg` `action=steps` `entity=<表>` `message=Update`：确认有哪些同步插件会跟着触发，副作用要提前说清楚。

## 步骤

1. 定集合：简单条件用 OData `filter`；跨表条件用 `dv_query` `action=fetchxml`（必须同时传 `entity`，且为 fetch 根实体）。fetchxml 结果会被 `top` 截断（上限 500），大集合要分页或用 count 分段。
2. 留快照：`dv_query` `action=query` `select=<主键,要改的列,modifiedon>` + 同一 `filter`，`top=500` 分页取全，记下 `id → 旧值`。这份快照是唯一能反向回滚的依据。
3. 出计划：
   - 更新用 `dv_write` `action=plan-batch`，`records=[{id, values}]`，单批不超过 1000 条。
   - 删除用 `dv_delete` `action=plan-filter`，同一 `filter`，`max` 默认 5000；计划会返回条数和 10 个样例 id。
4. 等确认：把「条数、目标列、旧值→新值样例 3 条、失败策略、是否级联删除」写清楚，用户确认后才 `action=execute`。
5. 执行：`dv_write` / `dv_delete` 的 `action=execute` + `planId`；记录 planId 与失败明细。
6. 失败处理：默认 `onError=abort`（首条失败即停），需要批量跑完时显式传 `onError=continue`；逐条读错误码——必填缺失、选项值越界、lookup 指向不存在、插件抛异常，四类原因对应四种修法。

## 成功校验

- 更新后条数不变（除非筛选条件本身依赖被改的列，此时要重算并说明差异）。
- 抽样 5 条读回目标列，值符合预期；`modifiedon` 已更新。
- 失败条数为 0，或每条失败都有归因。
- 删除后同一 `filter` 的 count 为 0；确认没有连带删掉不该删的子记录（看关系的级联设置）。

## 失败与回滚

- 执行前反悔：plan 可 `cancel` 或等 10 分钟自动过期，过期后 planId 失效。
- 部分成功后不要幂等假设：先按 planId 定位失败 id 集合，只对失败集合重跑。
- 回滚更新：用第 2 步快照生成反向 `plan-batch`（新值=旧值）；但插件、工作流、审计行产生的副作用无法回滚，必须明说。
- 回滚删除：本插件没有回收站/恢复原语，删除即不可逆。只能从备份、上一版迁移数据或用户手里补；所以删除计划必须先做 count + 抽样。
- 计算列、汇总列、rollup 字段即使出现在 attributes 里也不能写，遇到就排除并告知。

## 参数

`environment`、`entity`、筛选方式（`filter` 或 `fetchxml`）、要改的列与新值规则、单批条数（≤1000）、`onError`（默认 abort）、删除时是否接受级联影响。
