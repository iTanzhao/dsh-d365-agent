---
name: d365-agent-plugin-troubleshooting
description: "保存后自动化没触发或报错时的排查顺序：先看插件步骤注册与过滤字段，再看跟踪日志与异步作业，最后才动注册。适用于插件、工作流、异步作业失效定位。"
---

# 插件与异步作业排障

本技能以读为主，改注册是最后一步，改完必须回读核对过滤列与阶段。

## 适用场景

- 用户说"保存成功了，但该发生的事没发生"，或者"弹了一个看不懂的错"。
- 需要判断问题出在：步骤没注册、步骤被停用、过滤字段没覆盖、同步阶段抛异常、还是异步作业失败。
- 两个环境行为不一致，怀疑注册差异。

## 前置检查

1. `dv_org` `action=show`：看 plug-in tracing 设置。0 关闭、1 仅异常、2 全部。设置是 0 时，看不到日志不等于没执行。
2. `dv_pluginreg` `action=steps` `entity=<表>` `message=<Create|Update|Delete>`：确认有没有步骤、`statecode` 是否启用、阶段（10 预验证 / 20 预操作 / 40 后操作）、模式（0 同步 / 1 异步）。
3. 看这一步的 `filteringattributes`：空表示任何字段变更都触发；列了字段就只在这几个字段变更时触发，这是"保存了但没跑"最常见的成因。
4. `dv_job` `action=list` `state=failed`：异步侧有没有失败作业，先排除这一类。

## 步骤

1. 注册面：`dv_pluginreg` `action=assemblies` → `action=types` `assembly=<程序集>` → `action=steps`。`action=step` `id=<步骤 GUID>` 看阶段、过滤字段、配置、image。
2. 触发面：用 `dv_write` `action=create` 造一条最小测试记录（只填必填列），改一个目标列后再读；保留记录 id 便于之后 `dv_delete` 清理。只读表不要造数据。
3. 取日志：`dv_diag` `action=trace` `entity=<表>` `message=<消息>` `hours=1`；知道 correlationId 就直接按它查。`action=detail` `id=<日志 id>` 读异常全文与耗时。
4. 读结论：`exceptiondetails` 第一行通常是真正的错误；`messageblock` 看输入参数；`performanceexecutionduration` 看是否超时。
5. 异步侧：`dv_job` `action=get` `id=<作业 id>` 读错误文本；`dv_diag` `action=summary` 看按类型汇总的失败作业，区分"同步插件抛错"与"异步步骤/工作流失败"。
6. 判定表：
   - 步骤存在且启用、无任何 trace → 过滤字段不含被改列，或消息/阶段不匹配。
   - 有 trace 且 `exceptiondetails` 非空 → 插件内部逻辑错误，按异常原文定位。
   - 同步步骤成功、异步作业失败 → 问题在异步步骤或下游工作流。
   - 两个环境表现不同 → 用 `dv_pluginreg` 对齐两侧步骤：过滤字段、阶段、模式、rank、image 逐个比。
7. 真要改注册：`dv_pluginreg` `action=update-step`（改 `rank` / `filteringattributes` / `configuration`）或 `action=set-step-state`。先给出「改前值 → 改后值」计划并等确认；停用优先于删除。

## 成功校验

- 复现同一次写操作，trace 里出现预期步骤且无异常；对应异步 job 状态为成功。
- 改完注册后 `action=step` 复读：过滤字段、状态、阶段与计划一致。
- 测试记录已清理，或明确告知用户保留在哪。

## 失败与回滚

- `filteringattributes` 写错会静默停止触发，而且不报错。改前把原值记下来，回滚就是写回原值。
- 删除步骤不可恢复（要重新注册，rank 和 image 都得重建）。能用停用就不要删除。
- trace 有容量与保留期限制；日志为空且 tracing 已开，可能是步骤根本没执行，回到第 1 步。
- 本插件不能上传或更新程序集：需要重新部署 DLL 时，说明这必须在 UI 或用 Plugin Registration 工具完成，不要试图绕过。

## 参数

`environment`、`entity`、`message`、插件类型名片段、`correlationId`、时间窗（`hours` ≤168）、是否允许创建测试记录。
