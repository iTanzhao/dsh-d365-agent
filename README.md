# d365-agent

**English** · [简体中文](README.zh-CN.md)

A DeepSeek Harness (DSH) plugin for Dynamics 365 / Dataverse: **34 gated primitives**, Markdown **skills** for the workflows, and a local settings page. Every call goes through one gateway, and every write is *plan → confirm → execute*.

Status: **alpha 0.6.6**. See [CHANGELOG.md](CHANGELOG.md).

- Architecture: [docs/architecture.md](docs/architecture.md)
- Acceptance run: [docs/acceptance.md](docs/acceptance.md)
- Adding a skill: [docs/adding-skills.md](docs/adding-skills.md)

## Design

Two axes and one gate:

- **Primitives** are generic, consistent, and gated: 34 tools cover the operations an admin does in the maker UI.
- **Skills** are Markdown playbooks: adding a business workflow means adding a `.md` file, not shipping code.
- **One gate**: environment × operation class decides what may run; writes always need a human-confirmed plan.

Capability growth is data, not releases.

## Requirements

- DeepSeek Harness with plugin support (desktop build recommended).
- Node.js built-ins only — no third-party dependencies, no native modules.
- A Dataverse environment and an application user (client id + client secret) with the roles the operation needs.

## Install

```text
plugin_manager install_bundle target=<path-to-this-checkout>
```

Or install the directory from the DSH plugin manager. New sessions see the tools.

Plugin code (`index.js`, `tools/`, `lib/`) is **not hot-reloaded**: restart DSH after updating. The settings UI (`client.js`) only needs a browser refresh (F5).

## Configure

```text
dv_env action=save environment=dev url=https://contoso-dev.crm5.dynamics.com tenantId=<tenant-id> clientId=<app-id> clientSecret=<secret>
dv_env action=check environment=dev
dv_env action=permissions environment=dev
```

- Capabilities are toggled **in the settings page** (Plugins → D365 Agent → Plugin settings); there is no `set-permission` tool — `dv_env action=permissions` only reports the current matrix.
- Default on: `data.read`, `metadata.read`, `ops.read`.
- Default off: every write class — `data.write`, `data.delete`, `data.access`, `metadata.write`, `webresource.write`, `solution.write`, `security.write`, `message.invoke`, `workflow.write`, `plugin.write`, `ops.write` — plus `role.admin`, which `dv_security` reads need.
- Migration is a composition, not a class: moving records between environments is `data.read` on the source plus `data.write` on the target. No runtime check can reliably tell a migration apart from ordinary reads and writes, so the matrix does not offer a switch it could not enforce.
- Security administration is its own gate: writes to `systemusers`, `roles`, `fieldpermissions`, `teams`, `businessunits`, `fieldsecurityprofiles`, `workflows`, `webresources` and plugin registration tables require `security.write` / `workflow.write` / `webresource.write` / `plugin.write` even though they arrive as ordinary POST/PATCH calls. The gateway checks the path as well, so the rule holds outside the tool layer.
- Secrets go to `secrets.json` (mode 0600); `config.json` only references them. Resolution order: inline value in `config.json` → stored secret → the variable named by `clientSecretEnv` → `D365_<ENV>_<KIND>` → `D365_<KIND>`. A stored secret therefore wins over CI variables; clear it on the settings page (or leave it unset for a CI-only environment) so environment variables apply.
- Auth: application user + client secret (client credentials). No delegated or on-behalf-of sign-in in this version.

## How a call flows

```
model → dv_* tool → gateway (environment → capability → confirmation → auth/audit) → Dataverse
```

- **Environment gate**: the environment must be registered and its credential resolvable.
- **Capability gate**: the tool is mapped to one of 15 capability classes; the environment must allow that class.
- **Confirmation gate**: write tools first return a plan (target, count, old → new values, impact); the user confirms; the plan executes once and expires after 10 minutes. Batch writes can pass `executeNow=true` to plan and confirm on a single card (the preview is identical to the two-step card), and a plan approved near its expiry is renewed once.
- **Audit**: every call records who, which environment, which tool, and the outcome.

Skill files are plain text: they can only produce instructions, they cannot add tools, call Dataverse, or read credentials.

## Tools

| Tool | Capability | Description |
| --- | --- | --- |
| `dv_env` | — (local) | Register environments, test connectivity, show/update the permission matrix |
| `dv_whoami` | data.read | Who am I, which org, which roles |
| `dv_search` | data.read | Organization-wide full-text search (relevance search must be enabled) |
| `dv_org` | data.read | Organization identity and common settings (read-only) |
| `dv_query` | data.read | Query / count / group (multi-column, count/sum/avg/min/max) / FetchXML / paging |
| `dv_write` | data.write | Create / update / upsert / associate / batch |
| `dv_delete` | data.delete | Delete by GUIDs, or by filter via a previewed plan (cascade follows relationship settings) |
| `dv_access` | data.access | Share, modify share, revoke, change owner |
| `dv_state` | data.write | Win / lose / close / reopen opportunities, quotes, orders, incidents |
| `dv_metadata_read` | metadata.read | Tables, columns, forms, views, option sets, relationships, keys, custom APIs, dependencies |
| `dv_metadata_write` | metadata.write | Columns, option values, tables, relationships, alternate keys, custom APIs, view columns (planned + published) |
| `dv_view` | metadata.write (+ solution.write to publish) | System views: create / update (rename, add/remove columns, filter, order-by) / delete; publishes by default |
| `dv_form` | metadata.write (+ solution.write to publish) | Main form FormXml: list / show / add field / remove field / relabel / add tab or section; publishes by default |
| `dv_webresource` | webresource.write (preview reads: webresource.read) | Create / update web resources; `preview` writes a sandboxed local HTML preview |
| `dv_translate` | metadata.read / metadata.write | Localized display names by language, then publish |
| `dv_solution` | solution.write | Solutions, components, publishers, patches (create / promote), publish, export / import |
| `dv_security` | security.write (reads: role.admin) | Roles, teams, members, privileges |
| `dv_invoke` | per-message mapping | Single-message escape hatch; unregistered messages are refused |
| `dv_duplicate` | data.read / data.write | Duplicate rules, duplicate check, merge |
| `dv_attachment` | data.read / data.write / data.delete | Note attachments and file/image columns: list / download / upload / delete |
| `dv_job` | ops.read / ops.write | Async jobs: list / detail / cancel |
| `dv_diag` | ops.read | Plug-in trace logs and failed-job summary |
| `dv_audit` | data.read | Audit trail: who changed what, old → new values |
| `dv_workflow` | data.read / workflow.write | Classic workflows, business rules, actions: list/show, activate/deactivate |
| `dv_pluginreg` | data.read / plugin.write | Plug-in assemblies, types, steps, images: query + create/toggle/update/delete steps and images |
| `dv_import` | data.read / data.write | CSV import through the platform engine (parse → transform → import) and export |
| `dv_diff` | metadata.read (both sides) | Compare metadata across two environments: tables, columns, option sets, view columns |
| `dv_assess` | metadata.read (+ solution.write to export) | Dry-run a solution import: what would be created, overwritten, or missing |
| `dv_fieldsecurity` | data.read / data.write / data.delete | Field security profiles and column permissions: list / check / grant / revoke / assign |
| `dv_chart` | data.read | System / personal charts: list and show definitions (read-only) |
| `dv_dashboard` | data.read | Dashboards (systemform type 0): list, layout XML, referenced views/charts (read-only) |
| `dv_sitemap` | data.read | Site maps and model-driven apps: list / show / app inventory (read-only) |
| `dv_activity` | data.read / data.write | Tasks, phone calls, appointments, emails: list, create with a regarding link, complete |
| `dv_queue` | data.read | Queues and queue items (read-only; enqueue/routing is out of scope) |

Writes share one contract: plan → confirm → execute; metadata and batch plans expire after 10 minutes and are bound to environment and content hash.

## Skills

Twelve built-in skills ship with the plugin. Each one follows the same five sections — when to use / pre-checks / steps / verify / failure and rollback — and each states what it cannot do instead of inventing a detour.

Core workflows:

- `d365-agent-changes` — the generic change workflow: read structure → plan → confirm → execute → publish and verify.
- `d365-agent-metadata-compare` — compare two environments and produce a difference table with risk notes.
- `d365-agent-migration` — move records between environments: align structure first, migrate in batches, sample-verify.

Day-to-day operations and governance (why they are split this way and what is deliberately left out):

- `d365-agent-bulk-edit` — bulk update / bulk delete: count and sample → snapshot old values → batched plan → execute and reconcile failures.
- `d365-agent-query-analysis` — queries and data profiling: OData, FetchXML joins and aggregates, counting by a view's own definition.
- `d365-agent-plugin-troubleshooting` — plug-in and async job triage: registration → trace logs → async jobs → only then change registration.
- `d365-agent-solution-release` — solution release: import rehearsal → export → import → track the job → publish per entity → sample-verify.
- `d365-agent-security-review` — access review: user roles and team inheritance, privilege depth, cross-environment diffs, record and column level.
- `d365-agent-field-usage` — a column's blast radius: who references it in forms, views, flows and plug-in steps before you change it.
- `d365-agent-metadata-docs` — metadata documentation: dictionaries, option sets, relationship cascades, Mermaid ERD.
- `d365-agent-audit-investigation` — audit tracing: single-record timelines, queries by user/window, old→new values, a targeted rollback plan.
- `d365-agent-webresource-maintenance` — web resource publishing: find references, back up, write in small steps, publish, hard-refresh regress.

Manage them on the settings page (**Skills** tab): enable/disable, add a local `.md` via file picker, update, remove. Adding copies the picked file into the plugin data folder (`<data dir>/skills/`); removing deletes that copy and never the original file you picked. Built-in skills can only be disabled. Changes are local; restart DSH for new sessions.

Three sources, one priority: **local > community > bundled**. A local file with the same `name` overrides a community or built-in skill, which is how a team adapts a playbook without forking the project.

- **Built-in** — `skills/<name>/SKILL.md` (+ optional `SKILL.en.md` mirror); the loader discovers directories, so no code change is needed.
- **Community** — flat files in `other_skills/*.md`, contributed by pull request. Merge is the approval. See [other_skills/README.md](other_skills/README.md).
- **Local** — `<data dir>/skills/*.md` or any path added on the settings page.

Writing your own skill (file format, quality checklist, private-skill placement, troubleshooting): [docs/adding-skills.md](docs/adding-skills.md) · [简体中文](docs/adding-skills.zh-CN.md).

## Honest limits

- FormXml: `dv_form` edits fields on the **main form** only (add/remove/relabel). Custom sub-forms, multi-column layout and designer-level work stay in the browser.
- No N:N data migration; no cloud-flow editing, SSRS reports, backup/restore or environment lifecycle (PPAC).
- No ribbon diff, site map or chart/dashboard writes; no column type change; no auto-number or alternate keys — those steps belong to the UI or a solution. Column/table deletion exists as plan + confirm actions (`plan-delete-attribute`, `plan-delete-entity`); uploading a plug-in assembly is **not** supported — publish it through the UI or a solution.
- Deletes are final once confirmed; there is no restore action — a soft-deleted row only comes back if something else (the UI) restores it inside the recycle-bin window, and nothing promises that window is long enough.
- Import is asynchronous: the tool returns the `ImportJobId` when the service provides it; follow it with `dv_job action=get id=<ImportJobId>` (otherwise `dv_job action=list type=203 state=all` finds the latest job).
- The direct-access guard catches common tool arguments that point at an org URL; a hand-written `curl` can still bypass it. It is accident prevention, not an enforceable boundary — if you need a guarantee, put host-level egress rules or a network policy around the harness as well.
- Batch results are attached, not assumed: every sub-request carries a `Content-ID`; if a server echoes it, results map by id.
  Without it, the response must match in count, structure and `@odata.context` before order mapping is trusted — any doubt marks
  the whole chunk `unknown` (verify before retrying).
- `dv_invoke` is an escape hatch, not a master key: unknown messages are refused by `message-unclassified`.
- `dv_webresource action=preview` never renders inside the chat: it writes one local file whose resource runs in `sandbox="allow-scripts"` (opaque origin) with a CSP that blocks every external request, form, popup and top-level navigation; 256 KB cap, HTML only, one confirmation each time. Opening that file is the user's decision, and its scripts stay unable to reach the DSH page or the network.
- Translation: the Web API exposes no translation zip import/export, so `dv_translate` edits display labels only.

## Development

```text
node --test test/*.test.js
```

The project has no external dependencies and no build step; `client.js` is plain ESM loaded by the DSH web shell.

## Releasing

Put an npm token in the repository secret `NPM_TOKEN` (Settings → Secrets and variables → Actions), then push a version tag:

```text
npm version patch        # bumps package.json and creates vX.Y.Z
git push --follow-tags   # triggers .github/workflows/publish.yml
```

The workflow checks that the tag equals `package.json`'s version, runs `node --test`, and publishes with provenance. A push to `main` alone never publishes. A brand-new package name goes through npm's staged-publish review first, so the first version may take a while to appear.

## License

[MIT](LICENSE) — use it, fork it, ship it; keep the copyright notice.
