**English** · [简体中文](CHANGELOG.zh-CN.md)

# Changelog

## 0.3.0 (alpha) — 2026-12-04

### New primitives

- `dv_form`: add field / remove field / relabel on the main form's FormXml; publishes by default.
- `dv_diff`: compares tables, columns (type/required/length), option set values and view columns between two environments; returns differences only.
- `dv_assess`: solution import dry run — reads the package, checks it against the target metadata, and lists what would be created / overwritten / missing dependencies / unchecked; imports nothing.
- `dv_fieldsecurity`: field security profiles and column-level permissions (list / check / grant / revoke / assign).
- `dv_chart`, `dv_dashboard`, `dv_sitemap`: read-only views of charts, dashboards, site maps and model-driven apps.
- `dv_activity`, `dv_queue`: tasks/phone calls/appointments/emails, plus queues and queue items.
- `dv_translate`: read and write localized display names per language, then publish.
- `dv_query` supports paging (`maxpagesize` + a "next page" cursor); `dv_solution` gains a read-only component inventory.

### Quality and fixes

- Fixed the HTTP 400 on the "Pending plans" and "Audit" tabs: GET routes declared no `requestBody`, so the host channel rejected them outright.
- Skill management: list, enable/disable, add, upload, update, delete; upload reads the file in the browser and submits its text; write actions require a same-origin request and are audited.
- Plan-confirm-execute uniformly expires after 10 minutes, bound to environment and content hash; every write is planned first.
- 21 tests all pass; 34 tools.

## 0.2.0 — 2026-12-04

- Connection test fix: `organization` no longer writes `$select` (`version`, `urlname` return 400 on real orgs); the version now comes from `RetrieveVersion`.
- `dv_delete` supports delete by condition: `plan-filter` preview + `execute` recomputes and deletes in batches, cap configurable.
- Config page: deleting an environment cleans up credentials, cancels pending plans and invalidates the token; environment row actions are now icons.
- Data directory supports `D365_AGENT_HOME` and the DSH profile directory; environment variable names are case-insensitive.

## 0.1.0 — 2026-12-04

- Initial release: `dv_env`, `dv_query`, `dv_write`, `dv_delete`, `dv_access`, `dv_state`, `dv_whoami`, `dv_search`, `dv_org`, `dv_webresource`, `dv_attachment`, `dv_metadata_read`, `dv_metadata_write`, `dv_solution`, `dv_security`, `dv_invoke`, `dv_duplicate`, `dv_job`, `dv_diag`, `dv_audit`, `dv_view`, `dv_workflow`, `dv_pluginreg`, `dv_import`.
- One controlled gateway, plan-confirm-execute, per-environment operation classes, three built-in Markdown skills.
