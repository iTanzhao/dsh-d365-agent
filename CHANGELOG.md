**English** · [简体中文](CHANGELOG.zh-CN.md)

# Changelog

## 0.6.7 — 2026-12-09

### Fixed

- The 0.6.6 npm tarball shipped a UTF-8 BOM on `package.json`, `index.js`, `tools/write.js` and `README.md`. DSH
  validates a bundle by reading `package.json` with `JSON.parse`, which refuses the BOM (`SyntaxError: Unexpected
  token '\uFEFF' ... is not valid JSON`), so 0.6.6 could not be installed at all. The bytes are gone in 0.6.7.

### Added

- `test/encoding.test.js`: the suite now fails when any file that would be packed starts with `EF BB BF`, and
  re-checks that `package.json` starts with `{` and survives `JSON.parse`.

### Notes

- Install 0.6.7, not 0.6.6. 0.6.6 is immutable on the registry; mark it deprecated with
  `npm deprecate dsh-d365-agent@0.6.6 "Contains a UTF-8 BOM; install 0.6.7"`.

## 0.6.6 — 2026-12-09

### Fixed

- Writes to `solutions` / `publishers` through `dv_write` now require `solution.write`; a plain `data.write` grant no
  longer mints a patch or repoints a solution.
- `dv_query action=group` accepts a bare `aggregate="count"` (the single-string form no longer fails on the letter count).

### Added

- `dv_write` `plan-batch` accepts `executeNow=true`: the full preview goes on one confirmation card and the batch
  runs when it is approved, so a migration stops paying "plan-confirm + execute-confirm" for every plan. The card,
  the hash re-check and the single-use claim are the `execute` path, unchanged; declining leaves the plan pending.
- A plan approved within 60 seconds of its expiry is renewed instead of failing at claim time. Only `expiresAt`
  changes and the hash is recomputed over the same payload, so what was approved still runs.
- Batch execution lists the ids of the records it created (up to 20, with the primary-name value), so the next write
  does not have to search for the rows it just made.
- `dv_metadata_read` answers the two questions that come before a managed change: `resource=dependencies`
  (`component=table:x`, `column:t.c`, `webresource:name`) reports what blocks a delete through
  `RetrieveDependenciesForDelete`, entities and attributes carry `customizable` / `managed`, and
  `resource=custom_apis expand=params` lists each API's request parameters and response properties.
- `dv_solution` handles publishers and patches: `publishers`, `create-publisher`, `create-patch` (CloneAsPatch with a
  "version must be above the parent" guard) and `promote` (DeleteAndPromote), and `components resolve=true` names
  columns through their parent table.
- `dv_metadata_write` plans alternate keys (`plan-create-key` / `plan-delete-key`) and custom APIs
  (`plan-create-custom-api`, with request parameters, response properties and an optional plug-in type).
- `dv_form` can add a tab or a section (`add-tab` / `add-section`) by cloning a real one, so the cells it carries
  stay valid without a designer round trip.
- `dv_view action=update` takes `filter` / `orderby` and rewrites the view's FetchXML root filter and sort order
  (`eq/ne/gt/ge/lt/le`, `and`/`or`, `null`); a filter on a joined `link-entity` is never replaced.
- `dv_query action=group` takes `fields` and `aggregate` (`count`, `sum:col`, `avg:col`, `min:col`, `max:col`), so
  "how many per status per owner" is one call instead of one call per group value.

### Fixed

- Gate tables by what they are, not only by how they are addressed: writes to `workflow`, `workflow`-family metadata
  and web resources now require `workflow.write` / `webresource.write`, and plugin registration tables require
  `plugin.write` — the generic write tool can no longer reach them with plain `data.write`.
- `dv_env save` / `remove` (rename/delete, no confirmation) and every settings-page save go through one locked
  read-modify-write, so a concurrent page save can no longer restore a permission that was just revoked.
- Publishing is checked before the first write: form, view, web-resource and label edits ask for `solution.write`
  up front instead of failing after the change with "not authorized".
- `dv_metadata_read` `entities` no longer silently stops at the row cap: metadata rows are not paged server-side,
  so the tool now says when the answer is incomplete instead of pretending it is the whole list.
- A truncated page no longer hands out a "next page" link that skips the rows it dropped.
- View column edits write `layoutxml` and `fetchxml` together (a column added to only one renders empty).
- Audit reads fall back when a deployment rejects the `changedata` column, and no longer truncate old/new values to
  60 characters.
- Import counts rows with a quote-aware reader (a newline inside a quoted field no longer splits a record).
- `dv_activity` list reads `activitypointers` (the singular collection name answered 404 on some organizations).
- The plans page no longer wraps button labels. Status is a badge, the id is shortened with the full value in the
  tooltip, timestamps drop the year and the ISO `T`, and row actions are 26px icon buttons (eye = view, ⊘ = void,
  ✓ = mark verified) whose labels moved into `title`/`aria-label`, so the column width no longer depends on the
  language or font size and the table stays readable at the settings modal's width. "查看" now opens an in-page
  detail panel (environment, kind, timestamps, what it would write, result, raw JSON) instead of a browser prompt
  with a JSON blob.
- `dv_metadata_read` `custom_apis` / `sitemaps` no longer demand an `entity` (both are organization-level or fixed
  collections), and the Custom API step property is now the real column `allowedcustomprocessingsteptype` —
  `allowedsteptype` does not exist and made every call a 400.
- `dv_workflow action=show` no longer throws `SHOW_SELECT is not defined`: the show projection is a constant shared
  by the id and name paths.
- Collection-name resolution no longer dies on one 400: a deployment that rejects `$filter` on `EntityDefinitions`
  is treated as "no answer from this probe", and set names ending in `set` (`webresourceset`) resolve back to their
  table (`webresource`).
- `dv_query` `$select` accepts `_<lookup>_value` shadow columns when `<lookup>` is a lookup-shaped column, and keeps
  refusing them for plain columns with the real column names in the hint.
- `dv_metadata_read resource=option_sets` casts on the attribute collection so the payload actually carries
  `OptionSet`; when the metadata still has no options it falls back to `stringmaps` and says so, instead of
  returning a bare `LogicalName`.
- `dv_solution components` names the component types and takes `resolve=true` to name tables, views, forms, web
  resources, processes, plug-ins, roles and apps. Components without a standalone key (columns, options) keep their
  GUID and unrecognized type numbers print `类型 <n>` rather than a guess.
- A table name that resolves nowhere is named as such: `Collection name 'lvo_approvalsteps_' has no entity set`
  replaces the inherited "query parameter is not supported" 400, which misreported a missing table as a parameter
  problem and redacted the one useful token.
- A column name that does not exist is refused with candidates instead of a redacted 400: writes check the value keys
  against the table's metadata before anything is sent (`unknown-column`), and a `Could not find a property named …`
  answer from the server is turned into `可能是：…` with the nearest logical/schema names. The spelling is never
  rewritten — both spellings are legitimate — only suggested.
- `dv_metadata_read resource=entities` answers `startswith(LogicalName,'…')`-style questions (also `contains` /
  `endswith`, on `EntitySetName` / `SchemaName`) by filtering the table list after reading it, so "does this table
  exist" is one call. The pattern is never sent as a query parameter some deployments reject.
- `dv_metadata_read resource=attributes` honours `attribute=` as well as `name=`; it used to ignore it and return every
  column (truncated). One column, one request, and a misspelt one answers with the real candidates.

## 0.6.5 — 2026-12-06

### Fixed

- Batch results are attached to requests instead of assumed: every `$batch` part carries a stable `Content-ID`. A server that
  echoes it is mapped by id; without an echo, the part count, part structure and each `@odata.context` must agree with the
  request order. Any anomaly — missing, extra, duplicate, reordered or malformed part — marks the whole chunk `unknown` with
  a "verify before retrying" hint instead of a guessed success.
- The documented batch default is now `onError=abort` (it already was in code).
- New tests cover reordered, duplicate, extra, missing and context-mismatched sub-responses.

## 0.6.4 — 2026-12-06

### Fixed

- Skills and README now match the tools they describe: view definitions are `dv_query action=query view=…`, batch
  writes default to `onError=abort`, managed exports use `managed=true`, and rollback guidance states what a re-import
  can and cannot undo.
- `dv_solution action=import` returns the `ImportJobId` when the service provides it and points at `dv_job action=get`;
  the README no longer advertises `set-permission`, `upload-assembly` or `restore` actions that do not exist.
- The security-review skill states what the tools can and cannot answer: direct roles and `AccessRights` masks, but no
  team inheritance and no access-source attribution.

## 0.6.2 (alpha) — 2026-12-05

### Changed

- Adding a local skill now **copies** the picked `.md` into `<data dir>/skills/`, and removing
  it deletes that copy. The file you originally picked is never modified — so removing a skill
  no longer risks deleting a file outside the plugin, and re-adding the same file no longer
  produces a duplicate-id error.

## 0.6.0 (alpha) — 2026-12-05

### Security hardening (from an independent audit)

- `dv_write` `associate`/`disassociate` validated their `relationship` only for truthiness; a value like
  `../contacts(<guid>)#` was normalised by the URL parser into a `DELETE` of another record. Relationship names are now
  validated as OData identifiers, and the gateway refuses any request path containing `..`, `#`, backslashes or
  percent-encoded separators.
- `dv_metadata_write` column names (`plan-update-attribute`, `plan-add-options`, `plan-delete-attribute`) are validated
  the same way before they reach an OData key literal.
- Deleting an environment now also drops its stored grants; re-creating the key no longer silently restores them.
- `Test connection` runs the Dataverse URL allow-list, so a hand-edited `config.json` cannot send a token elsewhere.
- Audit `limit` is clamped to 1–500 instead of returning an empty 200 for negative values.

### Honest plan bookkeeping

- A plan is claimed *before* the zero-match check, so a concurrent cancel is never overwritten by “executed”.
- `partial` is a first-class plan status: a batch that failed some rows no longer stores `executed`.
- Rows (and links) that were never dispatched after an abort report `skipped`, not “result unknown”.

### Tamper-evident plans

- The plan hash now covers `expiresAt`, and a plan carrying `finishedAt` is refused even if its status was edited back
  to `pending`.

### Fixes

- A capability refusal on `metadata-write execute` now happens before the confirmation card instead of after approval.
- `metadata-write execute` checks the security-entity class of the plan's own table, not the `entity` argument.
- `assertRecordKey`/`assertEntityName`/`assertIdentifier` throw real `DvError`s, so their hints reach the model.
- The settings page “Remove skill” deletes uploaded skill files (it previously only edited `config.skills.added`).
- Missing client labels for plan statuses and `role.admin`; README now documents the actual credential precedence.
- Batch aborts pad un-sent operations with `skipped` results so callers can report per-row outcomes.

## 0.5.3 (alpha) — 2026-12-05

### Plugin icon

- Added `icon.svg` (36×36 viewBox, transparent, single-colour "D"), wired twice: the top-level `icon` field (takes priority) and the `./icon` export, both included in `files`. DSH's plugin list, plugin market and settings page read it; the row previously showed only the placeholder tile.

## 0.5.2 (alpha) — 2026-12-05

### Plugin listing metadata

- The package now ships `locale/en.json` and `locale/zh.json` with `meta.title` and `meta.description`, exported as `./locale/*.json`. DSH's Plugin Manager and Settings read those fields to show the name and one-line description without activating the plugin; previously the row had no description.

## 0.5.1 (alpha) — 2026-12-05

### Fixes found by a second review

- **Filter deletes can be planned again.** `dv_delete action=plan-filter` sampled `min(10, count)` ids and then refused any page that looked truncated, so every match set above 10 was rejected. Sampling is now explicit: a short page is expected, and the plan records the real count.
- **Filter deletes no longer fail on a missing context.** The execute path called `confirm(ctx, …)` without passing `ctx`; it also resolved the entity set but never imported the resolver.
- **Security administration tables need `security.write`.** Creating, updating, or upserting a row in `systemusers`, `roles`, `fieldpermissions`, `teams`, `businessunits`, or `fieldsecurityprofiles` previously required only `data.write`, which is exactly the "open the gate for myself" shortcut this project refuses. The gateway applies the same check by path, so the rule survives a caller that skips the tool layer.
- **Collection names trust the set, not the singular guess.** `resolveEntitySet` accepted a de-singularized logical name before asking for the set name itself. It now tries the exact logical name, then the collection name, and only accepts a singularized hit when it resolves back to the same set. Cache keys include the organization URL, so changing an environment's URL does not reuse the previous org's metadata.
- **Approvals show what they write.** Write cards list up to 10 records/links (with a count of the rest), single-write plans render their payload on the settings page, and plan details include the execution result. Finished plans stay visible in the plans list so the "per-row results are in settings" pointer is true.
- **`onError=abort` actually aborts.** A record-batch failure stops the relationship writes in the same plan; a `$batch` response with missing parts marks the chunk `unknown` (never "HTTP 0") and counts as a failure for abort.

## 0.5.0 (alpha) — 2026-12-05

### Hardening and read-side ergonomics

- **Write 401 is never replayed.** Only GET/HEAD retry after a token refresh; a write that hits 401 now fails with `auth-expired` and says the request may have reached the server, so nobody blindly re-sends a create.
- **Errors keep the server's words.** Failed responses carry a `detail` with the platform message (up to 8 KB) instead of only a 300-character single line.
- **Batch results are matched by request.** If the `$batch` response has a different number of parts than requests, every unmatched row is reported as `unknown` instead of silently shifting onto the wrong record.
- **Reads are compact by default.** Metadata, query, and audit lists show the first 10 rows plus a total; `detail: "full"` returns everything. Row counts no longer flood the model by default.
- **Partial reads say "unknown", not "empty".** `dv_env check` and `dv_whoami` distinguish "role could not be read" from "no roles", with a warning that the identity has no read access.
- **Plan files are pruned.** Pending plans older than 7 days (or beyond the newest 200 per environment) are removed on the settings page; `executing` and `unknown` plans are never deleted.
- **One batch policy.** Chunk size comes from inline config → config → environment, not three hard-coded `50`s.
- **Registration manifest.** Tool registration is wrapped: duplicate names fail fast and the registered set is available as `runtime.toolManifest`; the capability mapping test keeps the manifest, `TOOL_CAPABILITIES`, and `CAPABILITIES` in sync.

### Sandboxed Web Resource preview

- `dv_webresource action=preview` writes a read-only preview file for an HTML web resource. The resource runs inside `sandbox="allow-scripts"` (opaque origin, never `allow-same-origin`), and the CSP blocks every external request, form submission, popup, and top-level navigation. Size cap 256 KB, HTML only, one confirmation per preview, nothing is uploaded or published.
- This is a preview, not a renderer inside the chat: DSH renders assistant text, and running org HTML on the chat origin is exactly what this feature refuses to do.

## 0.4.6 (alpha) — 2026-12-04

- **One plan for records and relationships.** `dv_write action=plan-batch` now accepts `links` ([{action, id, relationship, targetEntity, targetId, entity?}], up to 1000) next to `records`; they execute in the same confirmed plan and the same atomic claim. Security relationships keep requiring `security.write`.
- **Skill actions are icons.** The skills table uses compact enable/disable and remove buttons with titles, so the local-file picker sits at the top of the page.
- **Metadata lookup by key first.** `EntityDefinitions(LogicalName='x')` is tried before the `$filter` form, with singular fallbacks for collection names (`accounts` → `account`), so deployments that reject `$filter` on metadata still resolve.
- **Bilingual guide: write a skill from a real delivery.** `docs/writing-skills-by-interview.md` / `.zh-CN.md` describe probing the real environment, asking in rounds, and turning each answer into a checkable rule, with a copy-paste prompt.

## 0.4.5 (alpha) — 2026-12-04

### Hardening from a code review

- **Batch results are never guessed.** A multipart response whose part count differs from the request count now fails the whole chunk closed: every row in it is `unknown` (and audited) instead of being mapped by position. Rows never sent because of `onError: "abort"` are reported `unknown`, not "skipped".
- **Single-record writes go through plans too.** create / update / upsert / associate / disassociate now create a short-lived plan, print its id and digest on the card, claim it atomically and finish it — the same immutable-payload guarantee batches have. A truncated preview approves the plan itself, and the full payload stays readable under "Pending plans" before executing.
- **config.json saves are serialized.** A lockfile (stale after 10 s) serializes whole-file writes, so two settings actions cannot drop each other's environment, policy or skill change.
- **Environment keys are normalized.** Keys are lowercased on load/save and `findEnv` lowercases lookups, so `Dev` and `dev` are the same environment; env-var derivation uses the same key.
- **Pagination links must be the environment's data path.** Accepted only under `/api/data/v9.x/` of the configured origin, with no fragment and no embedded credentials.
- **Rotating a client secret invalidates the cached token.** The token fingerprint now includes a digest of the secret, so a new secret takes effect on the next call instead of after the old token expires.
- **Skill bodies are capped at 64 KB** and marked when truncated, so one skill file cannot eat the prompt window.
- **Direct-access guard documented as a heuristic**, not a security boundary.

### Quality

- 40 tests pass; new coverage: pagination-link guard, config lock, environment-key normalization, secret rotation, batch part mismatch.

## 0.4.4 (alpha) — 2026-12-04

### Throughput: fewer round trips, less output

- **Plan writes and deletes go out as `$batch`.** `dv_write action=execute` and both `dv_delete` paths send their rows as independent requests inside one multipart batch (chunks of 50, `429` backoff, no change set), instead of one HTTP round trip per row. Per-row results are unchanged; `onError: "abort"` now means "stop after the failing chunk", which the card states.
- **Results default to a summary.** Batch and id-delete outputs are a count line plus up to 10 failing rows and a pointer to the plan; `detail: "full"` prints every row. A 1,000-row write no longer dumps a 1,000-row table into the conversation.
- **Token grants are single-flight.** Concurrent cold-cache calls for one environment share one `client_credentials` request instead of racing N grants.
- **Metadata lookups are cached with a TTL.** Entity set, primary key and entity info are cached for 5 minutes (bounded at 500 entries) and invalidated by metadata writes and environment removal; `dv_query`'s column verification and `sample` reuse the same entries.

### Quality

- 35 tests pass, including multipart batch parsing, per-part status mapping and the single-flight token grant.

## 0.4.3 (alpha) — 2026-12-04

### Write semantics, paging and capability honesty

- **`update` can no longer create.** `dv_write action=update` sends `If-Match: *`; a missing row is a `record-not-found` error instead of an upsert that the card called "updated". `action=upsert` now uses the platform's native key PATCH and reports whether the platform created or updated the row.
- **`upsert` reports what actually happened.** The old GET-then-POST path printed the requested key even when the created row ignored it; the native PATCH keeps the key from the URL.
- **A removed environment is really removed.** `dv_env action=remove` honours the confirmation (cancelling keeps the environment), then clears saved secrets, invalidates the cached token and cancels its pending plans — the same cleanup the settings page performs.
- **An unconfirmed import is reported as unknown.** A step with no job id, or a job still running after the timeout, stops the pipeline with `import-pending` and the import id, instead of continuing to "导入完成".
- **Pages stop looking complete when they are not.** `getPage` keeps the next link and reports rows cut from the page by the caller's budget; `dv_delete` filter matching and CSV export follow pages and refuse/report incomplete results; truncated JSON says how much was omitted and that the cut is not the next page.
- **`dv_diff` fails loudly when it cannot compare.** Only "this table has no such cast" 400/404 answers are ignored; rate limits, timeouts and 5xx now report an incomplete comparison.
- **Entity sets are resolved from metadata.** `opportunity → opportunities` works, via one cached `EntityDefinitions` lookup instead of an `s` guess; `dv_query`/`dv_write`/`dv_delete`/`dv_access`/`dv_attachment`/`dv_import export` all use it.
- **`role.admin` is a real capability.** `dv_security` reads asked for a class that did not exist; the 16th class is now in the matrix, off by default.
- **Deleting a column or a table is now possible.** `dv_metadata_write` gained `plan-delete-attribute` and `plan-delete-entity` (still plan → confirm → execute); deletions publish wholesale (`PublishAllXml`), because a scoped publish names an entity that no longer exists.
- **Display names come back in your language.** `dv_metadata_read` resolves `DisplayName`/`Label` by `D365_AGENT_DISPLAY_LANGUAGE`, then `displayLanguage`, then 1033 — instead of always 1033. Option-set values are included.
- **Unknown columns are named before the request leaves.** `dv_query` verifies `$select` against the table's metadata and reports `column-not-found` with the unknown names; file/image columns point at `dv_attachment`.
- **`sample` returns readable columns.** Without `select` it shows the primary key plus a small slice instead of every column the table has (notes get `subject/notetext/filename/mimetype/createdon`).
- **`read_page` reaches the big lists.** `dv_metadata_read`, `dv_job list` and `dv_diag trace` accept the next-page link a previous call returned; the link is still pinned to the environment inside the gateway.

### Quality

- 31 tests pass, including metadata-based entity-set resolution and the cache.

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
