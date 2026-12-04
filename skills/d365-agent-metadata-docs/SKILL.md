---
name: d365-agent-metadata-docs
description: "从元数据生成交付文档：表列字典、选项集清单、关系与级联、表单视图清单、Mermaid ERD。适用于项目交付、交接、评审前的结构说明。"
---

# 元数据文档生成

本技能只读，产出一份可直接交付的结构文档，不改任何东西。

## 适用场景

- 交付或交接时要把环境结构写成人能读的文档。
- 评审前要一份"这套定制到底有什么"的清单：表、列、选项集、关系、视图。
- 需要 ERD：只画实体和关系，不画全部列。
- 只要某几张表的字典，不需要整库。

## 前置检查

1. 定范围：哪些表（业务表还是全部，`filter=IsCustomEntity eq true` 只看自定义）、是否含系统表、要不要含全局选项集。
2. 定语言：显示名按语言码取（1033 英文 / 2052 简体中文），同一文档不要混。
3. 定输出：默认 Markdown 单文件；要 Word/Excel 就先生成 md，再交给本地 office 技能转换，本技能不直接产 Office 文件。
4. 规模：超过 50 张表就分批，一次只做一部分，避免把整库元数据灌进上下文。

## 步骤

1. 表清单：`dv_metadata_read` `resource=entities`，取 `LogicalName` / `SchemaName` / `PrimaryIdAttribute` / `PrimaryNameAttribute` / `IsCustomEntity` / `OwnershipType`。
2. 列字典：逐表 `resource=attributes`，按需 `select` 加 `MaxLength` / `Precision` / `IsAuditEnabled` / `IsSecured`。每表输出一张表：逻辑名、显示名、类型、必填、长度/精度、是否自定义。
3. 选项集：对每个 picklist 列 `resource=option_sets` `entity=<表>` `attribute=<列>`，输出值/显示名对照，并标注是局部还是全局。
4. 关系：`resource=relationships` `entity=<表>`，记录 1:N / N:N、引用表、`CascadeConfiguration`（删除/分配/合并的级联行为）。级联是交付文档里最容易被漏、最容易出事的一项。
5. 表单与视图：`resource=forms`（`select=name,type,formactivationstate`）、`resource=views`（`select=name,querytype,isdefault`），列清单即可，不要把 layoutxml 全文塞进文档。
6. ERD：用 Mermaid `erDiagram`，实体名用逻辑名，关系只保留"持有查找列"的边，每条边标注 1:N 或 N:N；列只保留主键、主名称、查找列。超过 30 个实体按模块分图。
7. 汇总输出一个 Markdown 文件：目录 → 环境与范围声明 → 每表一节（列/选项集/关系）→ 附录（全局选项集、级联规则汇总）。

## 成功校验

- 抽 3 张表与 maker UI 对照：列数、必填、选项值数量一致。
- ERD 上每条关系都能在 `resource=relationships` 里查到对应记录。
- 文档里不出现环境 URL、账号、令牌等敏感信息；环境只写别名。
- 分页取全：attributes/views 返回条数达到 `top` 时未说明"只取了一部分"就是缺陷，需续取或在文档里标注范围。

## 失败与回滚

只读，无回滚。常见问题与处置：

- 显示名取成英文或乱码：语言码不对，按目标语言重取。
- 计算列/汇总列没有长度或类型显示为特殊值：如实在文档里标注"计算列/汇总列"，不要编造长度。
- 关系重复：1:N 从两侧各查一次会看到双向记录，按 `ReferencingEntity` 去重。
- 托管与非托管混在一起：每张表标注来源解决方案，否则读者无法判断哪些能改。

## 参数

`environment`、表范围（清单或 `IsCustomEntity eq true`）、语言码、是否含全局选项集、是否要 ERD、输出目录。
