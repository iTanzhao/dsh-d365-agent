---
name: d365-agent-field-usage
description: "改列之前先查影响面：表单、视图、流程、图表、插件过滤字段里谁引用了它；再做显示名、必填、长度、选项值变更或重建列定义。适用于列治理、改名、加选项、复制字段。"
---

# 列的引用面与变更

本技能先查清谁在用这个字段，再动它；两张表的整体结构差异用 `d365-agent-metadata-compare`。

## 适用场景

- 要改显示名、必填、长度、精度、描述，先知道谁引用了它，避免改完表单/视图/流程出错。
- 要给选项集加值，先确认是否全局选项集、有没有被多处绑定。
- 要把某个列的定义复制到另一张表（"克隆字段"），本插件是读取源定义后重建，不是复制粘贴。
- 要判断某个列能不能删（本插件不能删，需要给出正确指引）。

## 前置检查

1. `dv_metadata_read` `resource=attributes` `entity=<表>` `name=<列>` `cast=<类型元数据>`：确认类型、必填、`IsCustomAttribute`、是否计算列/汇总列、是否绑定全局选项集。
2. `IsCustomAttribute=false` 且列来自托管解决方案：改它会在下次升级被覆盖，先说明。
3. 明确改什么：显示名/描述/必填/长度/精度属于 `plan-update-attribute` 可改范围；schema name、类型、删除列都不可改。
4. 选项集加值前，`resource=option_sets` 确认是局部还是全局；全局选项集改动会影响所有绑定它的表。

## 步骤

1. 表单：`dv_metadata_read` `resource=forms` `entity=<表>` `select=name,type,formxml`（默认 select 不含 formxml，必须显式要），在 formxml 里搜列逻辑名，得到"出现在哪些表单、哪个控件"。
2. 视图：`resource=views` `entity=<表>` `select=name,layoutxml,fetchxml`，分别搜三处：列展示、筛选条件、排序。
3. 流程与规则：`dv_workflow` `action=list` `entity=<表>`（category 0 工作流 / 2 业务规则 / 4 业务过程流），`action=show` `id=<GUID>` `raw=true` 后搜列名。业务规则和 BPF 引用了列，改名或改选项值会直接影响分支。
4. 图表与仪表板：`dv_chart` `action=list` `entity=<表>`、`dv_dashboard` `action=list`，`action=show` 读定义搜列名。
5. 插件与集成：`dv_pluginreg` `action=steps` `entity=<表>`，看 `filteringattributes` 是否含该列——含就意味着改这个列会触发对应插件。
6. 关系：`resource=relationships` `entity=<表>`，确认该列是否是查找列；查找列被引用时不能随意改类型。
7. 变更执行：
   - 显示名/描述/必填/长度/精度：`dv_metadata_write` `action=plan-update-attribute` → `action=execute`。
   - 加选项值：`action=plan-add-options` `labels=["123|显示名"]`，值必须在 1..1e9 内且不与现有值重复。
   - 复制到另一张表：读源列定义后 `action=plan-add-attribute` 重建（SchemaName 必须带发布者前缀，只允许字母数字）。
8. 发布：`dv_form` / `dv_view` 的写操作默认发布；纯元数据变更用 `dv_solution` `action=publish` `entities=[<表>]` 精确发布。

## 成功校验

- 复读 `resource=attributes` 确认新定义；`resource=option_sets` 确认新值出现。
- `dv_query` `action=group` `field=<列>` 能看到新选项值（有数据后）。
- 表单和视图在 UI 侧能正常打开（本插件无法渲染 UI，这一步请用户确认）。
- 必填改为 Required 后提醒：存量空值记录不会被自动补，后续创建/更新会失败。

## 失败与回滚

- 不能做的（无原语）：删除列、改 schema name、改列类型、删除或修改已有选项值、解除全局选项集绑定。这些都必须在 maker UI 或解决方案里做，直接说明，不要尝试变通。
- 必填可逆：`plan-update-attribute` `requiredLevel=None` 改回即可；删除列不可逆。
- 选项值一旦写入业务数据，只能停用不能改值；所以值要留余量、不要复用。
- 托管列的改动会在升级时被覆盖，改前告知，改后记录在交付说明里。

## 参数

`environment`、`entity`、列逻辑名、要改的属性与新值、新增选项值（值+显示名）、是否发布、复制列时的目标表与目标 SchemaName。
