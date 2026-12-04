# d365-agent

**English** · [简体中文](README.zh-CN.md)

A DeepSeek Harness (DSH) plugin for Dynamics 365 / Dataverse: **34 gated primitives**, Markdown **skills** for the workflows, and a local settings page. Every call goes through one gateway, and every write is *plan → confirm → execute*.

Status: **alpha 0.3.0**. See [CHANGELOG.md](CHANGELOG.md).

- Architecture: [docs/architecture.md](docs/architecture.md)
- Acceptance run: [docs/acceptance.md](docs/acceptance.md)
- Diagram (two pages): [docs/d365-agent.drawio](docs/d365-agent.drawio)

## Why this exists

The earlier `dsh-d365-kit` grew one tool per capability, so every new capability meant code, a release, and a permission checkbox. This rewrite inverts the split:

- **Primitives** are generic, consistent, and gated: 34 tools cover the operations an admin does in the maker UI.
- **Skills** are Markdown playbooks: adding a business workflow means adding a `.md`, not shipping code.
- **One gate**: environment × capability class decides what may run; writes always need a human-confirmed plan.

## Requirements

- DeepSeek Harness with plugin support (desktop build recommended).
- Node.js built-ins only — no third-party dependencies, no native modules.
- A Dataverse environment and an application user (client id + client secret) with the roles the operation needs.

## Install

```text
plugin_manager install_bundle target=<repo-root>
```

Or install the directory from the DSH plugin manager. New sessions see the tools.

Plugin code (`index.js`, `tools/`, `lib/`) is **not hot-reloaded**: restart DSH after updating. The settings UI (`client.js`) only needs a browser refresh (F5).

## Configure

```text
dv_env action=save environment=dev url=https://contoso-dev.crm5.dynamics.com tenantId=<tenant-id> clientId=<app-id> clientSecret=<secret>
dv_env action=check environment=dev
dv_env action=permissions environment=dev
dv_env action=set-permission environment=dev capability=data.write enabled=true
```

- Default on: `data.read`, `metadata.read`, `ops.read`.
- Default off: every write class — `data.write`, `data.delete`, `data.access`, `metadata.write`, `webresource.write`, `solution.write`, `security.write`, `message.invoke`, `workflow.write`, `plugin.write`, `ops.write`, `data.migrate`.
- Secrets go to `secrets.json` (mode 0600); `config.json` only references them. Environment variables `D365_<ENV>_<KIND>` take precedence (useful for CI).
- Auth: application user + client secret (client credentials). No delegated or on-behalf-of sign-in in this version.

## How a call flows

```
model → dv_* tool → gateway (environment → capability → confirmation → auth/audit) → Dataverse
```

- **Environment gate**: the environment must be registered and its credential resolvable.
- **Capability gate**: the tool is mapped to one of 15 capability classes; the environment must allow that class.
- **Confirmation gate**: write tools first return a plan (target, count, old → new values, impact); the user confirms; the plan executes once and expires after 10 minutes.
- **Audit**: every call records who, which environment, which tool, and the outcome.

Skill files are plain text: they can only produce instructions, they cannot add tools, call Dataverse, or read credentials.

## Tools

| Tool | Capability | Description |
| --- | --- | --- |
| `dv_env` | — (local) | Register environments, test connectivity, show/update the permission matrix |
| `dv_whoami` | data.read | Who am I, which org, which roles |
| `dv_search` | data.read | Organization-wide full-text search (relevance search must be enabled) |
| `dv_org` | data.read | Organization identity and common settings (read-only) |
| `dv_query` | data.read | Query / count / group / FetchXML / paging |
| `dv_write` | data.write | Create / update / upsert / associate / batch |
| `dv_delete` | data.delete | Delete by GUIDs, or by filter via a previewed plan (cascade follows relationship settings) |
| `dv_access` | data.access | Share, modify share, revoke, change owner |
| `dv_state` | data.write | Win / lose / close / reopen opportunities, quotes, orders, incidents |
| `dv_metadata_read` | metadata.read | Tables, columns, forms, views, option sets, relationships |
| `dv_metadata_write` | metadata.write | Columns, option values, tables, relationships, view columns (planned + published) |
| `dv_view` | metadata.write (+ solution.write to publish) | System views: create / update (rename, add/remove columns) / delete; publishes by default |
| `dv_form` | metadata.write (+ solution.write to publish) | Main form FormXml: list / show / add field / remove field / relabel; publishes by default |
| `dv_webresource` | webresource.write | Create / update web resources |
| `dv_translate` | metadata.read / metadata.write | Localized display names by language, then publish |
| `dv_solution` | solution.write | Solutions, components, publish, export / import |
| `dv_security` | security.write | Roles, teams, members, privileges |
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

Three built-in skills ship with the plugin:

- `d365-agent-changes` — the generic change workflow: read structure → plan → confirm → execute → publish and verify.
- `d365-agent-metadata-compare` — compare two environments and produce a difference table with risk notes.
- `d365-agent-migration` — move records between environments: align structure first, migrate in batches, sample-verify.

Manage them on the settings page (**Skills** tab): enable/disable, import a local `.md` via file picker, update, delete. Built-in skills can only be disabled, not deleted. Changes are local; restart DSH for new sessions.

Local skills live in `<data dir>/skills/*.md`; community skills are Markdown files under `other_skills/` merged by pull request.

## Honest limits

- FormXml: `dv_form` edits fields on the **main form** only (add/remove/relabel). Custom sub-forms, multi-column layout and designer-level work stay in the browser.
- No N:N data migration; no cloud-flow editing, SSRS reports, backup/restore or environment lifecycle (PPAC).
- The direct-access guard catches common tool arguments that point at an org URL; a hand-written `curl` can still bypass it. The gateway is not a network boundary.
- `dv_invoke` is an escape hatch, not a master key: unknown messages are refused by `message-unclassified`.
- Translation: the Web API exposes no translation zip import/export, so `dv_translate` edits display labels only.

## Development

```text
node --test test/*.test.js
```

The project has no external dependencies and no build step; `client.js` is plain ESM loaded by the DSH web shell.

## License

License is not decided yet — treat this as source-available for now and contact the maintainer before redistribution.
