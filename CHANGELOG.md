**English** · [简体中文](CHANGELOG.zh-CN.md)

# Changelog

## 0.4.2 (alpha) — 2026-12-04

### Skills: a community folder and a user-facing guide

- **New `other_skills/` folder.** Community skills are now flat `<id>.md` files in the repository, contributed by pull request; merge is the approval and the skill ships with the next release. One file per skill keeps review to a single diff.
- **Priority is local > community > built-in.** A local file with the same `name` overrides a community or built-in skill, so a team can adapt a playbook without forking the project; the settings page shows each skill's source.
- **New authoring guide.** `docs/adding-skills.md` (English) and `docs/adding-skills.zh-CN.md`: file anatomy, the four places a skill can live, the quality checklist, the community PR path, private-skill placement, and troubleshooting. `other_skills/README.md` plus `_template.md` give contributors a starting point.
- The loader skips templates (`_*.md`) and English mirrors (`*.en.md`) in `other_skills/`.

## 0.4.1 (alpha) — 2026-12-04

### Security and reliability fixes

- **Destructive deletes are gated.** `dv_delete action=execute` (filter-based delete) now shows the same confirmation card as the id path — plan id, payload digest, environment, filter, the *current* match count and sample ids — and re-counts after approval. A plan that grew past its cap is aborted, not executed.
- **Security administration is no longer reachable through `data.write`.** `dv_write action=associate` on `systemuserroles_association`, `teamroles_association`, `systemuserprofiles_association`, `teamprofiles_association` or `teammembership_association` now additionally requires `security.write`, with a warning on the card; the gateway enforces the same rule from the request path as a backstop for every caller.
- **Plans are single-use and crash-safe.** `claimPlan` takes a lock file, re-reads the plan under it, re-validates status/expiry/environment/hash, and persists `executing` before the first write. Applies to batch writes, filter deletes, metadata changes, CSV import and solution component adds. A runner that dies mid-write leaves `unknown`, which is reported instead of being silently re-runnable; a person can mark it checked from the settings page.
- **Cancelling races are closed.** Cancel and execute both go through the plan lock, so one wins and the other is told why. Cancelling an already-expired plan still works.
- **Pagination cannot leak the token.** `@odata.nextLink` follows only when it points at the configured environment's `/api/` root, with no credentials embedded.

### Approval transparency

- Approval cards carry a `sha256` digest of the exact payload and say when the preview is truncated; the settings page can now show a plan's real payload (200 batch records / 500 delete ids), and mark an interrupted plan as checked with a note that is written to the audit log.

### Quality

- 28 tests pass; `plans.test.js` covers one-shot claims, tamper detection, expiry, cancel-vs-execute, and the relationship/link guards.

## 0.4.0 (alpha) — 2026-12-04

### New skills

- Nine new built-in skills, each following the same five sections — when to use / pre-checks / steps / verify / failure and rollback — with a paired English edition:
  `d365-agent-bulk-edit`, `d365-agent-query-analysis`, `d365-agent-plugin-troubleshooting`, `d365-agent-solution-release`, `d365-agent-security-review`, `d365-agent-field-usage`, `d365-agent-metadata-docs`, `d365-agent-audit-investigation`, `d365-agent-webresource-maintenance`.
- Every skill names the steps the primitives cannot do (ribbon diff, column deletion, auto-numbering, assembly upload, recycle bin, …) and points at the UI or a solution instead of inventing a detour.
- New `docs/xrmtoolbox-skills.md` / `docs/xrmtoolbox-skills.zh-CN.md`: a capability matrix (about 45 items, ✅ skillable / 🟡 partial / ✗ rejected) with the reasoning, to consult when adding skills later.

### Quality and fixes

- The skill loader now scans the `skills/` directory (`bundledSkillDirs()`), so adding a built-in skill needs no code change; folders without a `SKILL.md` are ignored.
- New tests: bundled skill ids are unique, descriptions stay in a routable length range, and the English mirror must exist.
- 21 tests pass (core 9 / tools 1 / confirm 4 / auth 3 / compare 4).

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
