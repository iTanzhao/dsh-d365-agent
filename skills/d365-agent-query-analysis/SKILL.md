---
name: d365-agent-query-analysis
description: "把业务问题变成可执行查询：OData 过滤、FetchXML 关联与聚合、直接跑组织视图口径、服务端精确计数。适用于数据画像、核对视图返回多少条、导出前评估规模。"
---

# 查询与数据画像

本技能只读，不改数据：先用查询和计数把问题的规模与形状弄清楚，再决定改什么。

## 适用场景

- "有多少条"、"按状态分一下"、"这批数据长什么样"：先给口径和规模，再谈改动。
- 需要跨表取数的关联查询，或 sum/avg/max/group 类聚合。
- 业务说"视图里就 30 条，为什么报表是 300 条"：直接跑组织视图，而不是照着重写过滤条件。
- 导出前评估：会不会超过 5000 行、要不要分段。

## 前置检查

1. `dv_whoami`：读到的数据受角色和业务部门范围限制，count 是"你能看到的条数"，不是全库条数。
2. 表名和列名先 `dv_metadata_read` `resource=entities` / `resource=attributes` 确认，不要凭记忆拼逻辑名；只记得前缀时用 `filter="startswith(LogicalName,'lvo_approval')"`（一次调用答「这张表存不存在」），写列的 `attribute=` 只读那一列。
3. 涉及 datetime 列的过滤，先确认用户要的是本地日期还是 UTC，两者会差一天。
4. 目标行数超过 500 时提前说明：`dv_query` 单次最多 500 行，需要 `page` 续页或分段。

## 步骤

1. 简单查询用 OData：`dv_query` `action=query`，`select` 只列需要的列，`top` ≤500；返回里的 `page` 原样传回即可续页，不要自己拼 filter 去翻页。
2. 精确条数用 `dv_query` `action=count` + `filter`：服务端聚合，不受 5000 行限制。
3. 分布用 `dv_query` `action=group` `field=<列>`：看每个取值有多少条，返回值最多 500 组。
4. 关联查询用 FetchXML：`<link-entity name="account" from="accountid" to="parentaccountid" alias="p">`，`alias` 必须给且唯一，否则列冲突；结果列用 `alias.列名` 引用。
5. 聚合用 FetchXML `aggregate="true"`：给 `<attribute name="estimatedvalue" alias="total" aggregate="sum"/>`，group 用 `<attribute name="statecode" alias="state" groupby="true"/>`；聚合查询不要再加 `orderby` 之外的排序假设。
6. 视图口径：`dv_query` `action=query` `view="<视图名>"` `entity=<表>`（`view` 是参数，不是 action）。它直接执行组织保存的 FetchXML，包含视图自己的筛选和排序；这是回答"视图里为什么是这个数"的唯一可信方式。
7. 导出：`dv_import` `action=export` `entity=<表>` `select=...` `filter=...` `top=...` 生成 CSV；大结果集先 count，再决定 top 与分段。
8. 交叉验证：`count` 与同条件 `fetchxml`（非聚合）的实际行数对不上，通常是权限范围、视图自带 top、或 link-entity 放大了行数。

## 成功校验

- 聚合结果的组数等于 `group` 返回的组数；各组条数之和等于 `count`。
- 关联查询抽样 3 条，逐字段核对 join 没有产生重复行。
- 视图口径的数字与 UI 视图底部的计数一致（不一致就指出是哪一层差异：安全范围 / 视图 top / 关联）。

## 失败与回滚

只读，无回滚。常见失败与处置：

- `link-entity` 缺 `alias` → 列名冲突报错，补 alias。
- `fetchxml` 少了 `entity` 参数 → 工具直接拒绝，补上 fetch 根实体逻辑名。
- 聚合里出现未分组的列 → 平台报错，把该列改成 groupby 或从 select 去掉。
- 查不到数据：先排除权限范围，再排除筛选条件里的时区/选项值（选项值传数字，不传显示名）。
- 一次拉太多：不要用 top=500 反复翻页拼全表，先 count 再分段，或改用导出。

## 参数

`environment`、`entity`、筛选条件（OData 或 FetchXML）、要取的列、`top`（≤500）、是否聚合及聚合方式、视图名（按视图口径时）、导出目标路径。
