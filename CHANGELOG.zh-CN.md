[English](CHANGELOG.md) · **简体中文**

# 变更记录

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
