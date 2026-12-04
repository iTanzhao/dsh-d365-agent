[English](CHANGELOG.md) · **简体中文**

# 变更记录

## 0.4.2（alpha）— 2026-12-04

### 技能：社区目录与面向使用者的指南

- **新增 `other_skills/` 目录**：社区技能是仓库里的扁平 `<id>.md` 文件，经 PR 贡献；合并即批准，随下一个版本发布。一个技能一个文件，评审只看一个 diff。
- **优先级改为 本地 > 社区 > 内置**：同 `name` 的本地文件可以覆盖社区或内置技能，团队改流程不必 fork 项目；设置页会显示每个技能的来源。
- **新增编写指南**：`docs/adding-skills.zh-CN.md`（英文版 `docs/adding-skills.md`），含文件结构、技能可放的四处位置、质量清单、社区 PR 流程、私有技能放法与排障；`other_skills/README.md` 与 `_template.md` 给贡献者起点。
- 加载器会跳过 `other_skills/` 里的模板（`_*.md`）与英文对照（`*.en.md`）。

## 0.4.1（alpha）— 2026-12-04

### 安全与可靠性修复

- **按条件删除补上确认。** `dv_delete action=execute` 现在和按 id 删除一样弹确认卡：计划 id、载荷摘要、环境、筛选条件、**当前**匹配数与样例 id；确认后复算，超出上限中止而不是照删。
- **安全类关联不能再借 `data.write` 蒙混。** `dv_write action=associate` 命中 `systemuserroles_association`、`teamroles_association`、`systemuserprofiles_association`、`teamprofiles_association`、`teammembership_association` 时必须另有 `security.write`，确认卡写明它属于安全配置；网关按请求路径同样兜底，对任何调用者生效。
- **计划单次执行、崩溃安全。** `claimPlan` 先加锁、锁内重读计划、重验状态/过期/环境/摘要，再落 `executing`；批量写、条件删、元数据、CSV 导入、解决方案加组件全部改用它。执行中途崩溃留下 `unknown`，不会被悄悄重跑；人可在设置页核对后标记已核对。
- **作废与执行的竞态关闭。** 两者都走计划锁：先到先得，后到者收到明确原因；已过期的计划仍然可以作废。
- **分页不会带走 token。** `@odata.nextLink` 只在指向当前环境的 `/api/` 根时才会跟随，且不允许链接里带凭据。

### 审批透明度

- 确认卡带载荷的 `sha256` 摘要，预览被截断时明确提示；设置页可以查看计划的真实载荷（批量写 200 条 / 删除 500 个 id），并能对中断的计划写备注后标记已核对，备注进审计。

### 质量

- 测试 28 项全过；`plans.test.js` 覆盖单次认领、篡改检测、过期、作废与执行互斥、关系与链接守卫。

## 0.4.0（alpha）— 2026-12-04

### 新增技能

- 9 个新内置技能，全部按「适用场景 / 前置检查 / 步骤 / 成功校验 / 失败与回滚」五段撰写，中英双语成对：
  `d365-agent-bulk-edit`、`d365-agent-query-analysis`、`d365-agent-plugin-troubleshooting`、`d365-agent-solution-release`、`d365-agent-security-review`、`d365-agent-field-usage`、`d365-agent-metadata-docs`、`d365-agent-audit-investigation`、`d365-agent-webresource-maintenance`。
- 每个技能都写明原语做不到的步骤（ribbon diff、删列、自动编号、程序集上传、回收站等），指到 UI 或解决方案，不给绕路方案。
- 新增 `docs/xrmtoolbox-skills.zh-CN.md` / `docs/xrmtoolbox-skills.md`：能力选型矩阵（约 45 项，✅ 可技能化 / 🟡 部分覆盖 / ✗ 不做）与取舍理由，供以后新增技能时对照。

### 质量与修复

- 技能加载器改为扫描 `skills/` 下的目录（`bundledSkillDirs()`），新增内置技能不再需要改代码；目录里没有 `SKILL.md` 会被忽略。
- 新测试：内置技能 id 唯一、description 长度在可路由区间、英文镜像必须成对存在。
- 测试 21 项全过（core 9 / tools 1 / confirm 4 / auth 3 / compare 4）。

## 0.3.0（alpha）— 2026-12-04

### 新增原语

- `dv_form`：主窗体 FormXml 的加字段 / 删字段 / 改显示名，默认发布。
- `dv_diff`：两个环境的表、列（类型/必填/长度）、选项集值、视图列对照，只回差异。
- `dv_assess`：解决方案导入预演——读包、按目标元数据核对，列出会新建/会覆盖/会缺依赖/未核对的部分，不导入任何东西。
- `dv_fieldsecurity`：字段安全配置文件与列级权限（list / check / grant / revoke / assign）。
- `dv_chart`、`dv_dashboard`、`dv_sitemap`：图表、仪表板、站点地图与模型驱动应用的只读查看。
- `dv_activity`、`dv_queue`：任务/电话/预约/邮件与队列、队列项。
- `dv_translate`：按语言读写本地化显示名并发布。
- `dv_query` 支持分页（`maxpagesize` + 「下一页」游标）；`dv_solution` 增加只读的组件清单。

### 质量与修复

- 修复「待执行计划」「审计」标签页的 HTTP 400：GET 路由未声明 `requestBody`，宿主通道直接拒绝。
- 技能管理：列表、启停、添加、上传、更新、删除；上传走浏览器读文件文本再提交，写动作要求同源请求并记审计。
- 计划-确认-执行统一 10 分钟过期、与环境、内容 hash 绑定；写操作一律先计划。
- 测试 21 项全过；工具 34 个。

## 0.2.0 — 2026-12-04

- 连接测试修复：`organization` 不再写 `$select`（`version`、`urlname` 在真实组织上会 400），版本改用 `RetrieveVersion`。
- `dv_delete` 支持按条件删除：`plan-filter` 预览 + `execute` 复算后分批删，上限可配。
- 配置页：删除环境时清理凭据、取消待执行计划、失效 token；环境行操作图标化。
- 数据目录支持 `D365_AGENT_HOME` 与 DSH profile 目录；环境变量名大小写不敏感。

## 0.1.0 — 2026-12-04

- 初版：`dv_env`、`dv_query`、`dv_write`、`dv_delete`、`dv_access`、`dv_state`、`dv_whoami`、`dv_search`、`dv_org`、`dv_webresource`、`dv_attachment`、`dv_metadata_read`、`dv_metadata_write`、`dv_solution`、`dv_security`、`dv_invoke`、`dv_duplicate`、`dv_job`、`dv_diag`、`dv_audit`、`dv_view`、`dv_workflow`、`dv_pluginreg`、`dv_import`。
- 一条受控网关、计划-确认-执行、按环境授予操作类、三个内置 Markdown 技能。
