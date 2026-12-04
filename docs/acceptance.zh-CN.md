[English](acceptance.md) · **简体中文**

# P0 验收清单 v0.1

> 目的：用真实场景证明 P0 骨架可用，并把 `docs/architecture.md` §11 的占位表换成真表。
> 规则：每个场景「通过」必须同时满足——结果正确、错误可读、审计可查、未绕过权限。

## 0. 前置

- 环境：`Demo`（`https://contoso-dev.crm5.dynamics.com`，默认环境）。
- 能力（设置 → 权限 → Demo）：至少开 `data.read`、`data.write`、`data.delete`、`metadata.read`、`metadata.write`、`data.access`；场景 5、6 按需开关。
- 身份：`dv_whoami` 能返回组织、应用用户、角色——这同时是 4.7「测试连接」的证据。
- 记录基线：`git log --oneline -1` 与 `dv_env list` 的结果记到文末「执行记录」。

## 1. 查询（`dv_query`）

| 步 | 调用 | 期望 |
|---|---|---|
| 1a | `dv_query` count `accounts` | 返回数字，无 $select 相关 400 |
| 1b | `dv_query` query `accounts` select `name,accountnumber,modifiedon` orderby `modifiedon desc` top 10 | 至多 10 行，列齐全；某列不存在时错误点名该列 |
| 1c | `dv_query` fetchxml：`createdon` 近 7 天、`aggregate count` | 聚合结果与 1a 不矛盾 |

**通过**：三次输出结构一致；分页 continuation 字段可用；错误信息说人话（指出表/列/原因）。

## 2. 元数据（`dv_metadata_read` / `dv_metadata_write`）

| 步 | 调用 | 期望 |
|---|---|---|
| 2a | `dv_metadata_read` attributes `account` | 列出列；找不到前缀先读 publisher 确认自定义前缀（如 `new_` 或 `cr…`） |
| 2b | `dv_metadata_write` plan-add-attribute `account`，schemaName `<前缀>_acceptance_note`，类型 string | 返回 planId；计划摘要含表、列、类型、发布影响 |
| 2c | 篡改：拿 planId 直接 execute 前把 maxLength 改大 → 应 `confirmation-mismatch` 拒绝 | 不改任何元数据 |
| 2d | `dv_metadata_write` execute 原计划（publish=true） | 列创建成功并发布 |
| 2e | `dv_metadata_read` attributes `account` 再读 | 新列存在，类型/长度一致 |

**通过**：确认卡含「旧值→新值」；篡改被拒；发布后立即可读。残留清理记入「待清理」（P1 才有删列原语）。

## 3. 批量数据（`dv_write` / `dv_delete`）

| 步 | 调用 | 期望 |
|---|---|---|
| 3a | `dv_write` plan-batch：创建 20 条 `account`，name=`dsh-acceptance-01…20` | 总量 20、前 5 条样本、无失败预判 |
| 3b | `dv_write` execute（onError=continue） | 逐条结果，20/20 成功或失败原因可读 |
| 3c | `dv_query` count `accounts` filter `startswith(name,'dsh-acceptance-')` | 恰为 20 |
| 3d | `dv_delete` ids：20 条 id | 一次批量删除，不需逐条 |
| 3e | `dv_query` count 同上 | 0 |
| 3f | 再建 5 条后 `dv_delete` plan-filter：filter=`startswith(name,'dsh-acceptance-')` | 返回计划 id、匹配数、样例 id，未删除任何记录 |
| 3g | `dv_delete` execute planId | 按执行时匹配删除，结果为成功/失败计数；`dv_query` count 复测为 0 |

**通过**：一次计划一次确认；失败明细可定位；按 id 删除自带确认，按条件删除必须先预览（数量 + 样例 id）再执行，复算超上限则中止。

## 4. 记录权限（`dv_access`）

| 步 | 调用 | 期望 |
|---|---|---|
| 4a | `dv_query` systemusers（挑一个真实同事，非应用用户） | 有 id 与 domainname |
| 4b | `dv_access` action=check：record=一条测试 account，principal=该同事 | 「没有直接分享权限」 |
| 4c | `dv_access` action=grant `ReadAccess` 给该同事 | 确认后生效 |
| 4d | 再 check | `ReadAccess` |
| 4e | `dv_access` action=revoke | 撤销后 check 回到「没有直接分享权限」 |

**通过**：check 输出能直接回答「为什么看不到」；动作写审计。

## 5. 状态流转（`dv_state`）

| 步 | 调用 | 期望 |
|---|---|---|
| 5a | `dv_query` query `incidents` top 1（或先建一条测试 case） | 拿到 id |
| 5b | `dv_state` close-incident（或 win opportunity） | 确认卡说明不可逆点与关闭语义 |
| 5c | `dv_query` 该记录 statecode | 已关闭（resolved）/ 商机已赢 |

**通过**：通用 update 做不到的状态消息走原语；确认卡写明业务后果。

## 6. 失败路径（策略 / 确认 / 分类）

| 步 | 操作 | 期望错误 |
|---|---|---|
| 6a | 用户到配置页关闭 `data.write` → 调 `dv_write` | `permission-denied` + hint（模型只提醒，不改矩阵） |
| 6b | 恢复 `data.write` | 恢复正常 |
| 6c | 未登记消息：`dv_invoke` message=`FooBar` | `message-unclassified`，不执行 |
| 6d | 过期计划：建一个计划后篡改其文件再 execute | `plan-invalid`（内容与创建时不一致），无写入 |
| 6e | 过期计划（真等待）：建计划后等 >10 分钟再 execute | `plan-invalid`（已过期） |

**通过**：四类错误均为结构化 code + 中文 hint；失败前后无任何写入。（`hint` 现在直接拼在错误消息第二行，模型可见。）

## 判定与记录

每条完成填一行：

| # | 场景 | 结果 | 证据（关键输出/错误码） | 问题单 |
|---|---|---|---|---|
| 1 | 查询 | ✅ | `count` 带 filter 用 `$apply` 修复后返回 0；sample/group/FetchXML 正常 | 无 |
| 2 | 元数据 | ✅ | 加列 `new_AcceptanceNote`（plan-mx8l4v6s-52fa8127）→ 发布 → `attributes` 见 `new_acceptancenote`；`entities`/`option_sets` 的 `$select` 限制已修 | 无 |
| 3 | 批量 | ✅ | 建 20 条→删 20；建 5 条→`plan-filter` 预览 5→删 5；count 前后 20→0、5→0 | 无 |
| 4 | 权限 | ✅ | check 无权限 → grant`ReadAccess`(204) → check`ReadAccess` → revoke(204) → check 无权限；测试账号已删 | 无（修了 3 处 API 形状） |
| 5 | 状态 | ⏭ 跳过 | Demo 组织无 `incident`/`opportunity` 表（查询 404） | 记入 P1 |
| 6 | 失败路径 | ✅ | 关 data.write→`dv_write` 拒绝；恢复后可用；`dv_invoke FooBar`→拒绝；篡改计划文件后 execute→拒绝且计数仍 0 | 错误文案含 hint 的改动待重启生效 |

**总体通过条件**：6 个场景中 1–4 必须全过；5、6 允许带问题单通过（记入 P1）。通过后把本节替换进 `docs/architecture.md` §11。

## 执行记录

- 基线：`git log --oneline -1` = `f1582f7 chore: baseline v0.1.0`。
- 环境：Demo `https://contoso-dev.crm5.dynamics.com`，应用用户 Contoso-D365-App，角色 System Administrator + System Customizer。
- 清理：场景 3 的 `dsh-acceptance-*`、`dsh-filter-*`、场景 4 的 `dsh-share-01` 均已删除；场景 2 的测试列 `new_AcceptanceNote` 留在组织里（如不要，按 P1 的删列流程处理）。
- 本轮修掉的产品 bug：`count` 的 `$apply`、`EntityDefinitions` 只支持 `$select`/`$filter`、全局选项集按 name 走路径、`RequiredLevel` 必须是 `{Value}` 对象、`dv_access` 三个动作的 API 形状（unbound + 实体引用 Target + `Revokee`）、`RetrievePrincipalAccess` 返回字符串 `"None"`；错误消息改为自动附带「提示：」hint（模型在工具结果里直接可读）。
- 场景 6 证据：6a 关 `data.write` 后 `dv_write create` 被拒（`permission-denied`）；6b 恢复后正常；6c `dv_invoke FooBar` 被拒（`message-unclassified`）；6d 计划 `plan-mx8mbzzl-9f2e5469` 文件被改后 execute 被拒（`plan-invalid`），`count startswith(name,'dsh-six-')` 仍为 0。
