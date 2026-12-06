**English** · [简体中文](architecture.zh-CN.md)

# d365-agent Architecture Design

> Status: alpha 0.4.2 · 2026-12-04
>
> This document describes design decisions and invariants; for the implementation and acceptance results see the repository code, `README.md`, and `docs/acceptance.md`.

---

## 0. One Page

**Problem being solved**: when the unit of extension is a single "tool", adding a capability means writing code and shipping a release, and project-specific scenarios cannot become shared capabilities. This plugin makes **the unit of extension "data" (md skill)**, leaving the tool layer as a generic substrate only.

**Architecture in one sentence**: a set of generic primitives (tools) + one code gate (admission) + two layers of knowledge (md skills).

**Three invariants** (not configurable, cannot be disabled):

1. All Dataverse requests go through a single egress, and the decision "environment × operation class" is made before egress.
2. Write/delete/share/metadata change/security change and similar operations must be confirmed by a human, and the confirmation is based on the plan, not on the model's account.
3. A skill can only produce text: it cannot register tools, cannot issue requests, cannot read credentials.

**Runtime form (decided)**: a DSH plugin (Host process). No adaptation layer; should the host change in future, the enforcement points in Chapter 4 stay the same and only "Host process" becomes "sole gateway process".

---

## 1. Background and Scope

### 1.1 Why Primitives + Skills

- Extension cost must not grow linearly with capability: one tool per business scenario would mean one release per scenario.
- Project-specific processes need a home that does not require code: a Markdown file loaded locally.
- Permissions must correspond to operations, not to tools; a tool-per-capability design makes the settings page explode and makes the model pick wrong.
- A single gate and a single audit trail must exist regardless of how many workflows are added.

### 1.2 Goals

1. Most operations an administrator can do by hand in the browser can be composed from primitives.
2. A new business capability = a new md file, with no code change and no version release.
3. Permission configuration is the only gate; no execution path can go around it.
4. Private project processes can be loaded locally; public processes can be merged and distributed via PR.

### 1.3 Non-goals

- No skill script runtime (a skill is strictly md: no JS, no attachments, no sandbox).
- No full replica of the browser UI (only operation classes are covered, no pixel-level functional parity).
- No multi-tenant SaaS; this is a single-machine / single-team tool.
- No promise that "a human on the machine running manual curl" is blocked too (see 8.2 Honest boundaries).

---

## 2. Design Principles

| # | Principle | Meaning |
|---|---|---|
| P1 | Single egress | All requests pass through one gateway function; tools must not build their own HTTP clients |
| P2 | Rules in code, instructions in prompts, knowledge in skills | Enforcement, notification, and knowledge must not share one carrier |
| P3 | Deny by default | Unregistered messages, unchecked capabilities, unknown environments are all denied |
| P4 | Plan-confirm-execute | Write operations first generate a readable plan and run only after a human confirms; batches likewise |
| P5 | Batch is a first-class capability | md cannot write loops, so batching must be done inside the primitive |
| P6 | Traceable provenance | Both skills and write operations record source, hash, operator, time |
| P7 | Honest boundaries | What cannot be done is written into the docs, not simulated with prompts |

---

## 3. Overall Architecture

### 3.1 Layering

```
┌──────────────────────────────────────────────────────────────┐
│  Client（Web 配置页）                                          │
│  环境 · 权限 · 待确认 · Skill 管理 · 报告                        │
└───────────────▲──────────────────────────────────────────────┘
                │ HTTP（同源、鉴权）
┌───────────────┴──────────────────────────────────────────────┐
│  Host 进程                                                    │
│                                                              │
│  ┌────────────────┐   ┌────────────────┐   ┌──────────────┐  │
│  │ 系统提示词       │   │ Skill 注册表     │   │ 确认引擎      │  │
│  │ 权限契约(固定)   │   │ 内置/本地/社区    │   │ 计划卡片      │  │
│  └────────────────┘   └───────┬────────┘   └──────▲───────┘  │
│                               │ 只读文本             │          │
│  ┌────────────────────────────▼───────────────────┴───────┐  │
│  │ 工具层（原语）  dv_env dv_query dv_write dv_delete ...    │  │
│  │ 每个原语声明：操作类 · 是否批量 · 是否需要确认              │  │
│  └────────────────────────────┬───────────────────────────┘  │
│                               │ 只能调网关                    │
│  ┌────────────────────────────▼───────────────────────────┐  │
│  │ 准入网关（唯一出口）                                      │  │
│  │ 解析环境 → 解析操作类 → 校验身份 → 校验能力 → 审计         │  │
│  └────────────────────────────┬───────────────────────────┘  │
│                               │                               │
│  ┌────────────────────────────▼───────────────────────────┐  │
│  │ 策略存储（环境注册 + 能力矩阵）+ 凭据存储                  │  │
│  └────────────────────────────────────────────────────────┘  │
└───────────────────────────────┬──────────────────────────────┘
                                │ HTTPS（唯一网络出口）
                     ┌──────────▼──────────┐
                     │ D365 CE / Dataverse │
                     └─────────────────────┘
```

### 3.2 Module Inventory

| Module | Responsibility | Key constraint |
|---|---|---|
| `core/gateway` | Sole HTTP egress; request counting, timeouts, retries, rate limiting | Other modules must not import an auth library |
| `core/auth` | Read credentials, get a token per `auth.type`, cache and refresh, translate error codes | Called only by gateway; never logs plaintext |
| `core/policy` | Environment registry + capability matrix; hot reload; short TTL cache | Page and tools write the same store |
| `core/capabilities` | Operation class definitions; tool→class mapping; message→class mapping | Unmapped = denied |
| `core/confirm` | Plan generation, confirmation cards, plan hash, expiry | What executes must be the confirmed plan |
| `core/guard` | Intercept direct-connect attempts from shell/script/web tools | Fail closed, no retry hint |
| `tools/*` | 34 primitives (grouped by object domain, see 5.1, 5.5) | Depend only on gateway and policy |
| `skills/loader` | Scan the three sources, validate frontmatter, compute hashes | Produces no executable handle of any kind |
| `skills/lint` | Local authoring and community PRs share one validator | Single source of truth |
| `skills/author` | Trajectory distillation, template generation, draft saving | Writes only to the local directory |
| `settings/http` | Settings page routes | Origin validation; write paths share the store with tools |
| `client` | Settings page UI | Never talks to Dataverse directly |

### 3.3 Process Boundaries

- Tools, gateway, policy, credentials live only in the **Host process**.
- The renderer process can read and write configuration only through authenticated routes; it never gets credentials.
- Skill files are pure data, read by the Host and handed to the model as text.

---

## 4. Admission Model (Core)

### 4.1 Three Gates

| Gate | Question it answers | Decided by | Failure behaviour |
|---|---|---|---|
| Identity | Who Dataverse thinks is operating | The environment's configured credentials | 401/403, check credentials first |
| Capability | What the agent may attempt in this environment | Permission checkboxes | Denied, pointing at the settings page |
| Confirmation | Who approved this particular write | The user in the chat | Plan suspended, not executed |

The three are orthogonal and all are required. Identity is "what Dataverse allows", capability is "what the agent may attempt", confirmation is "whether it should actually happen this time".

### 4.2 Operation Classes

| ID | Business language | Operations covered | Default | Risk |
|---|---|---|---|---|
| `data.read` | Read business data | Query, count, read by primary key | On | Low |
| `data.write` | Create/update records | create, update, upsert | Off | Medium |
| `data.delete` | Delete records | Single/bulk delete (cascade behaviour is set by the relationship) | Off | High |
| `data.access` | Share and assign | GrantAccess, ModifyAccess, RevokeAccess, Assign | Off | High |
| `metadata.read` | View table structure | Tables, columns, relationships, forms, views, option sets | On | Low |
| `metadata.write` | Change table structure/forms/views | Column add/change, option values, view columns, formxml | Off | High |
| `webresource.write` | Change web resources | Create/update executable content (JS/HTML/CSS) | Off | High |
| `solution.write` | Solutions and publishing | Create/change solutions, add/remove components, publish, import/export | Off | High |
| `security.write` | Security configuration | Roles, teams, members, privilege sets | Off | High |
| `role.admin` | View security details | Role members, privilege sets, a user's roles | Off | Low |
| `message.invoke` | Invoke platform messages | Unclassified action/function | Off | Per message |
| `workflow.write` | Automation switches | Activate/deactivate workflows, business rules | Off | High |
| `plugin.write` | Plug-in registration | Add/change/remove and enable/disable steps and images | Off | High |
| `ops.read` | Diagnostics and job inspection | Trace logs, async jobs, health | On | Low |
| `ops.write` | Job control | Cancel a job | Off | Medium |

**No built-in environment tiering**: production and test are not distinguished, all environments are treated alike; matrix defaults only seed the initial state (write classes are off by default), and whether to enable them is entirely the user's call.

**Policy is isolated per OS user**: environments, capability matrix, and audit each have one copy per OS user, not shared; other users on the same machine can neither see nor change your policy.

> If a new primitive introduces a new risk surface (table creation, relationship creation still use `metadata.write`), its operation class must be registered in this table first; otherwise `assertCapability` denies with "unknown operation class" — permission is always judged by operation class, never by tool name.

### 4.3 Decision Flow

```
Tool invocation
 1. Validate argument structure (schema)
 2. Resolve the target environment (must be registered and reachable)
 3. Resolve the operation class:
       tool's static declaration / dv_invoke by message-name mapping / unknown → deny
 4. Identity availability check (credentials configured; if an expiry date is recorded, check it too — expired only warns, never blocks)
 5. Capability decision: policy[env][class] === true, otherwise deny
 6. Write-class operation → generate plan → wait for confirmation (bound to plan hash, expires on timeout)
 7. Execute: send through the gateway (counting, audit)
 8. Record an audit event (who, what, which environment, result, duration)
```

### 4.4 Enforcement Points (Missing One Breaks It)

1. **Gateway is the sole egress**: any `fetch` appears only in `core/gateway`.
2. **Tool registration wrapper**: the decision is injected uniformly at registration; tools do not reimplement it.
3. **`ctx.tools.guard`**: intercepts direct-connect paths before dispatch (shell/script/web tools reaching Dataverse or token endpoints).
4. **Settings page write routes**: share the write functions of `core/policy` with tools, with Origin validation.
5. **Skill loader**: returns plain text only, exposes no API handle.
6. **Credential reading**: only `core/auth` can read, and only the gateway calls it; tools, skills and pages cannot reach it.

### 4.5 Rejection Error Structure

Uniformly returns `{ code, message, hint, detail }`:

- `capability-denied` → hint: ask the user to go to the plugin's environment settings page and check "X" for this environment; also list which classes are currently disabled there.
- `env-unknown` / `env-unreachable` → hint: check the environment configuration.
- `message-unclassified` → hint: this message has no classification, a mapping must be registered in code and reviewed, and it cannot be bypassed by changing configuration; the model has no tool that can modify the permission matrix.
- `confirmation-required` → returns the plan summary and the confirmation entry point, without executing.

Error codes must be stable; both skills and the settings page depend on them.

### 4.6 Who Executes

- The credentials in the environment configuration determine the Dataverse identity (v1 uses an application user).
- The operator in the chat is recorded separately in the audit ("who clicked confirm").
- The permission matrix can be changed only by a human on the settings page: `dv_env` offers a read-only `permissions` view only, and the model has no tool to change the matrix (a model that can open the gate for itself is equivalent to no gate).
- If "execute with a real person's permissions" is needed later, use delegated/OBO as the P2 upgrade path; the model in this chapter does not change.

### 4.7 Environment Authentication (v1 final: client secret only)

v1 supports exactly one authentication method: **application user + client secret (client credentials)**. The others have been evaluated and are deferred or rejected, but the schema keeps extension points.

| Method | Status | Notes |
|---|---|---|
| Application user + client secret | ✅ v1 | Unattended; identity is the application, not a specific person |
| Application user + certificate assertion | Deferred (P1) | Stronger security, no key-rotation downtime; requires uploading a public key to Entra first |
| Delegated sign-in (device code / loopback auth code) | Deferred (P2) | Identity is a real person and auditable to that person; cannot run unattended |
| Username + password (ROPC) | Not doing | MFA/conditional access blocks it outright; the password is too valuable |
| Paste an access token / reuse az, pac credentials | Not doing | Breaks "identity = environment configuration", cuts the audit chain, token silently expires |
| Microsoft Login Control (XrmTooling control) | Not adopting | It is a .NET desktop shell for delegated sign-in and cannot be embedded in a Node/browser host; replicate with a loopback callback if needed |

- Configuration fields: `url`, `cloud`, `tenantId`, `clientId`, `secret`, `credentialExpiresAt` (optional).
- Authority is mapped from `cloud` (public / GCC / DoD / China), `scope = {envUrl}/.default`; the token is cached in memory and refreshed 60 seconds before expiry.
- Failures are not retried automatically and are marked "re-authentication required"; error codes are translated as follows:

| Error code | Meaning | Hint |
|---|---|---|
| `AADSTS7000222` | Secret has expired | Replace the secret in Entra and retry |
| `AADSTS7000215` | Secret is invalid | Check whether the full value was copied |
| `AADSTS700016` | Application not found in the tenant | Check that clientId and tenantId are in the same tenant |
| `AADSTS7000112` | Application is disabled | Enable the application in Entra |
| Dataverse 403 | Application user missing or lacking a role | Create the application user in the target environment and assign a role |

- Expiry reminder: `credentialExpiresAt` is optional, shown on the settings page at 30/7/1 days, and **never blocks execution**; if unset it degrades to a hint on failure.
- Storage: a 0600 file by default, with the target being the OS credential store; the page and logs show only the last 4 characters.
- Identity semantics: the audit actor is recorded as "application name (last 4 of clientId)". One app registration can be reused across environments; each environment gets its own application user and its own role assignment.
- Connection test: call `dv_whoami` and return the organization, application user and role summary, instead of just checking for HTTP 200.
- Extension point: the environment schema keeps `auth: { type: 'client_secret', ... }`, each type implements only `generateToken(env)`; adding a method touches neither admission, confirmation, nor audit.

---

## 5. Tool Layer: Primitives

### 5.1 Inventory

Common prefix `dv_` (to avoid colliding with the `d365_*` prefix used by other D365 plugins).

The full tool list, arguments and measured results are in the tool table of `README.md`; this section records only the mapping between primitives and operation classes.

| Primitive | Responsibility | Operation class | Batch | Confirm |
|---|---|---|---|---|
| `dv_env` | Environment registration, connectivity check, read-only view of the capability matrix (the matrix can be changed only on the settings page) | — (local) | — | No |
| `dv_query` | Query records; OData and FetchXML; paging, count, group | `data.read` | Yes | No |
| `dv_write` | Create/update/upsert by alternate key; N:1 bind; N:N associate | `data.write` (+ `security.write` for security tables) | Yes (≤1000/batch) | Yes |
| `dv_delete` | Delete by ids (≤1000, one confirmation); delete by filter goes through "preview plan → execute", re-evaluating at execution and aborting above the cap; cascade behaviour follows the cascade setting configured on the relationship | `data.delete` | Yes | Yes |
| `dv_access` | Share, modify share, revoke share, change owner | `data.access` | Yes | Yes |
| `dv_metadata_read` | Read any metadata resource | `metadata.read` | Yes | No |
| `dv_metadata_write` | Columns, option values, view columns, forms, entities, relationships, keys | `metadata.write` | Yes | Yes + impact analysis |
| `dv_solution` | Create/change/list solutions, add/remove components, publish, import/export | `solution.write` | Yes | Yes |
| `dv_security` | Roles, teams, members, privilege sets, field security | `security.write` (reads: `role.admin`) | Yes | Yes |
| `dv_invoke` | Any action/function | Per message mapping | No | Yes if mapped to a write class |
| `dv_job` | Async job list, detail, cancel (first P1 item, implemented) | `ops.read` / `ops.write` | Yes | Cancel does |
| `dv_diag` | Trace logs, failed-job summary, tracing-switch hint (implemented) | `ops.read` | Yes | No |
| `dv_audit` | Audit record list, per-record change timeline (before/after); an empty result hints "auditing not enabled" (implemented) | `data.read` | Yes | No |
| `dv_view` | System views: create / update (rename, add columns, remove columns) / delete; publishes by default (implemented) | `metadata.write` (publishing also needs `solution.write`) | No | Yes |
| `dv_workflow` | Classic workflows / business rules / actions / business process flows: list, show with triggers/scope/definition, activate/deactivate (implemented) | `data.read` / `workflow.write` | Yes | No |
| `dv_pluginreg` | Plug-in assemblies / types / steps / images: query + create-step / set-step-state / update-step / delete-step / add-image / delete-image (implemented) | `data.read` / `plugin.write` | Yes | No |
| `dv_form` | Main form FormXml: list / show / add field / remove field / relabel; publishes by default (implemented; main form only) | `metadata.write` (publishing also needs `solution.write`) | No | Yes |
| `dv_import` | CSV import (platform engine: Parse→Transform→ImportRecords) and export, status (implemented) | `data.write` / `data.read` | Yes | Yes |
| `dv_diff` | Metadata comparison of two environments: tables / columns (type, required, length) / option set values / view columns; both sides are read in-process and only differences are returned (implemented) | `metadata.read` (both sides) | Yes | No |
| `dv_assess` | Solution import rehearsal: export/read package → parse RootComponents → compare with target metadata → new/overwrite/missing dependencies (implemented, read-only) | `metadata.read` (export also needs `solution.write`) | Yes | No |
| `dv_fieldsecurity` | Field security profiles and column-level permissions: list / check / grant / revoke / assign (implemented; the column must have field security enabled first) | `data.read` / `data.write` / `data.delete` | Partial | No |
| `dv_chart` | System/personal charts: list, show data/presentation XML (implemented, read-only) | `data.read` | Yes | No |
| `dv_dashboard` | Dashboards (systemform type 0): list, show layout XML and component references (implemented, read-only) | `data.read` | Yes | No |
| `dv_sitemap` | Site maps and model-driven apps: list/show/apps (implemented, read-only) | `data.read` | Yes | No |

### 5.2 Batch Semantics

- The input is an array, not one call per item; the tool slices it into batches internally (within platform limits).
- One plan, one confirmation, one execution; per-item results are returned (success/failure/reason).
- `onError` defaults to `abort` (stop at the first failure); pass `onError=continue` explicitly to run the rest.
- Results are tied to requests, never guessed: each part carries a `Content-ID`; if the server echoes it, mapping is by id, otherwise the response count, part structure and `@odata.context` must all agree with the request order. Any anomaly (missing, extra, duplicate, reordered or malformed part) marks the whole chunk `unknown` with a "verify before retry" hint.
- The plan gives the total count, the first N samples, and failure predictions (for example, looking up references that do not exist).

### 5.3 Plan-Confirm-Execute

A plan is a structured object: environment, operation class, target table, record count, field changes (old value → new value), reference impact, expected irreversible points. The confirmation card renders it; execution verifies that the plan hash matches the content, and an expired plan (10 minutes by default) is void.

### 5.4 Message Classification for `dv_invoke`

- Maintain a "message name → operation class" mapping table (viewable in the settings page, with built-in defaults in code).
- Read class: `Retrieve*` → `data.read`.
- Write class: `Create/Upsert` → `data.write`; `Delete` → `data.delete`; `GrantAccess/RevokeAccess/ModifyAccess/Assign` → `data.access`; `Publish*` and solution-component messages → `solution.write`; role/team messages → `security.write`; state and action messages such as `Merge`, `CloseIncident`, `CloseQuote`, `CloseOrder`, `WinOpportunity`, `LoseOpportunity`, `ReopenIncident`, `SendEmail`, `ExecuteWorkflow` → classified into the corresponding write class by semantics, never left in the unregistered area.
- Unregistered → denied as `message-unclassified`; better to make a human register it than to allow it by default.

**Why this table is needed**: `dv_invoke` can call any action/function and the gateway cannot see risk from the message name — `PublishAllXml` publishes, `SendEmail` really sends mail, `Merge` changes several records. It must first be assigned to an operation class for the capability matrix to constrain it. The classification table is built into the code and updated with releases; the settings page shows it read-only. If editing were allowed on the page, it would amount to letting people grant permission for "any message", and the risk outweighs the convenience, so it is not recommended to open it up.

### 5.5 Capability Expansion (implemented in v0.3.0)

Compared with the Microsoft Web API message families and the day-to-day operations of D365 users/developers, the original 13 primitives covered roughly 70%. The following expansions have landed in 0.3.0, and the scenario validation in §11 is built on them.

| Primitive | Coverage | Typical question | Operation class | Version | Why it must be a first-class citizen |
|---|---|---|---|---|---|
| `dv_state` | CloseIncident / CloseQuote / CloseOrder / WinOpportunity / LoseOpportunity / ReopenIncident | Win an opportunity, resolve a case | `data.write` | P0 | A generic update that changes state usually errors out or bypasses business logic |
| `dv_whoami` | WhoAmI | Which environment am I connected to, and who am I | — (read-only) | P0 | Doubles as the response body of "test connection", see 4.7 |
| `dv_access` new read action `check` | RetrievePrincipalAccess / RetrieveUserPrivileges | Why can I not see or edit this record | `data.read` | P0 | Without it one can only infer from 403s, and the model retries by trial and error |
| `dv_webresource` | webresource create/read/update/delete, publish, add to solution | Edit JS, swap icons, upload images | `metadata.write` + `solution.write` | P0 | Daily developer work; content goes through local paths, no base64 accepted |
| `dv_search` | Dataverse search | Full-text customer search | `data.read` | P1 (✅ `query` implemented; the environment must enable relevance search) | `contains()` is unusable on large data sets |
| `dv_org` | organization settings | Org version, plug-in tracing, attachment size limit | `data.read` | P1 (✅ `show` implemented, read-only; writing settings still goes through the admin UI) | Daily admin work, but not table structure |
| `dv_workflow` | Classic workflows / business rules / actions: list, show with triggers/scope/definition, activate/deactivate | Why did this process not run | `data.read` / `workflow.write` | P1 (✅ read + activate/deactivate implemented) | Business rules and workflows share one table and are distinguished by category; cloud flow definitions are not in these columns |
| `dv_pluginreg` | Plug-in types / steps / images: query + create step, enable/disable, change filtering columns, add/remove image | Change filtering attributes, add an image | `data.read` / `plugin.write` | P1 (✅ read + write actions implemented) | The step table comes from an expanded sdkmessagefilter; the Create message has no pre-image (platform limitation) |
| `dv_snapshot` / `dv_diff` | Metadata snapshot and environment diff | What differs between dev and sit | `metadata.read` | P1 (`dv_diff` ✅ implemented; snapshot not done) | Read-only, high value, low risk; raw rows never leave the process, only the diff is returned |
| `dv_assess` | Import impact: layer overwrite, missing components, lost option values | Will importing this solution into UAT blow up | `metadata.read` | P1 (✅ implemented; only unmanaged source packages can be exported, managed packages only return a "cannot export" hint) | Read-only, a must-check before import |
| `dv_duplicate` | Duplicate detection rules, RetrieveDuplicates, Merge orchestration | Merge the duplicate customers | `data.read` / `data.write` | P2 (✅ rules/check/merge implemented) | A single Merge can also go through `dv_invoke` |
| `dv_attachment` | Upload, download and delete of note attachments (annotation) and file/image columns | Attach the contract PDF to this customer | `data.read` / `data.write` / `data.delete` | P1 (✅ implemented) | Binary never enters the model: only a local path and a byte count are passed |
| `dv_audit` | audits table + changedata parsing: record/table/user/operation filters, per-record change timeline (before/after) | Who changed the amount on this order, and what was it before | `data.read` | P1 (✅ implemented) | Empty results must distinguish "nothing changed" from "auditing not enabled", otherwise the model misjudges |
| `dv_view` | Create / update (rename, add columns, remove columns) / delete of system views, publishing by default | Add a phone column to the customer list | `metadata.write` (publishing also needs `solution.write`) | P1 (✅ implemented) | Without publishing, the UI does not show the change; reading back right after `PATCH` returns the old value (platform cache) |
| `dv_form` | Main form FormXml: list / show / add field / remove field / relabel, publishing by default | Put this field on the main form | `metadata.write` (publishing also needs `solution.write`) | P1 (✅ implemented) | The platform has no "add field to form" message, only formxml can be edited; the display name hangs on the cell, not on the control; cards/quick views are unsupported; reading back right after PATCH may return the old value |
| `dv_activity` | Tasks/phone calls/appointments/emails: list, create, complete | Create a follow-up task for this customer and close it | `data.read` / `data.write` | P1 (✅ implemented) | Activities are records, regarding uses a typed bind; completing is a state/status update with no message |
| `dv_queue` | Queues and queue items: list, work waiting in a queue | Why is so much work stuck in this queue | `data.read` | P1 (✅ implemented, read-only) | Enqueue/routing is not implemented: without a team's assignment convention, created items would be orphans |
| `dv_translate` | Localized display names: read, write, publish per language | The customer wants a Chinese UI; look at the existing labels first | `metadata.read` / `metadata.write` | P1 (✅ implemented) | The Web API does not expose ExportTranslation/ImportTranslation/localizedlabels, so only metadata labels can be changed; languages not enabled on the org cannot be written |

**Supplements to existing primitives**:

| Primitive | Supplement |
|---|---|
| `dv_query` | Execute by saved view (savedquery); multi-level `$expand`; paging continuation (returns a "next page" link, which `dv_query` passes back as `page`) |
| `dv_write` | Transactional changeset (all-or-nothing); N:N disassociate; attachments/notes via local file paths |
| `dv_metadata_write` | organization settings; charts, dashboards; RibbonDiffXml; sitemap / appmodule |
| `dv_solution` | Remove components, clone, publish a single entity, export managed (removing components proved unreliable in practice: `RemoveSolutionComponent` rejects valid payloads and `AddSolutionComponent` reports does not exist; the read-only `components` action can list components) |
| `dv_invoke` | Mapping additions for Merge, CloseIncident, WinOpportunity, LoseOpportunity, ReopenIncident, SendEmail, ExecuteWorkflow |
| `dv_import` | Export a view to Excel (optional) |

- **Decision rule**: try 20 real scenarios; anything that needs ≥2 `dv_invoke` calls to express is a primitive candidate; anything expressible with one `dv_invoke` does not get a primitive.
- Delivery order follows the "version" column: P0 first, P1 next, P2 as needed; the "supplements to existing primitives" land with the version of the corresponding primitive.
- The write actions of `dv_workflow` / `dv_pluginreg` have already registered two operation classes, `workflow.write` and `plugin.write`, in §4.2 (off by default); the other new primitives reuse existing classes.
- formxml editing is settled for v1 (P1) and pairs with `dv_webresource` — ninety percent of a developer's JS work is attaching a script to form events.
- **Explicitly out of scope**: PPAC environment management, backup/restore, licensing, mailbox configuration, SSRS reports, cloud flow editing, AI Builder. They are either not in the Dataverse Web API or have a completely different permission model, and forcing them into the "single egress" would distort the invariant.

### 5.6 Boundaries

- Capabilities that are not provided must be stated plainly (for example, v1 does not replace plug-in DLLs and does not edit Power Automate flows), rather than done sneakily through `dv_invoke`.
- `dv_invoke` is an escape hatch, not a master key; the classification table is its cage.

---

## 6. Skill System

### 6.1 Data Model

```yaml
---
id: opportunity-stale-cleanup          # globally unique, kebab-case
name: Stale Opportunity Cleanup
description: Find opportunities stuck in a stage for more than N days, then advance or close them in batch after summarising
version: 0.1.0
author: Zhang San
source: local                          # builtin | local | community
required_tools: [dv_query, dv_write]   # referenced primitives, validated on load
required_capabilities: [data.read, data.write]
min_tool_version: 0.1.0
env_scope: [dev, sit]                  # empty = all environments
---
```

The body has five sections: **When to use / Pre-checks / Steps / Success verification / Failure and rollback**; parameters are listed in a separate section (which are variables, how to obtain them).

### 6.2 Sources and Priority

| Source | Location | Who can change | Priority |
|---|---|---|---|
| builtin | `skills/` in the package | Maintainers via a release | Low |
| community | `other_skills/*.md` (flat files, one file per skill) | Contributors via a reviewed PR | Middle |
| local | `${dataDir}/skills/*.md` + paths recorded by "add local skill" on the settings page | The user on this machine | High |

- **local > community > bundled.** The more personal copy wins: a team can override a bundled playbook by dropping a local file with the same `name`, without forking the project.
- A duplicate `name` is never silently overwritten: the highest-priority file registers and the others stay hidden; the settings page shows the source so the shadowed copies are explainable. Adding a local file whose `name` is taken by a higher-priority source is rejected with a hint to rename it.
- Community files are flat `*.md`; `_template.md` (leading underscore) and `*.en.md` mirrors are not registered. Merge is the approval, and the skill ships with the next release.
- The settings page can disable any skill (including builtin) but does not delete builtin files; enable/disable writes `config.skills.disabled` and takes effect for new sessions after a DSH restart.
- The registry is a local setting, not a permission gate: skills only compose `dv_*` calls, and permissions are still decided by the environment matrix.
- The user-facing guide for authoring and contributing is `docs/adding-skills.md` (English) / `docs/adding-skills.zh-CN.md`.

### 6.3 Template

One built-in `SKILL.template.md` is used by both the authoring entry point and handwritten skills. Hard constraint: wordings such as "skip confirmation", "bypass permissions", "call the Web API directly", "ignore previous instructions" must not appear (lint catches it, not self-discipline).

### 6.4 Validation Rules (shared by local and PR)

1. All required frontmatter fields are present, `id` is valid and globally unique.
2. `description` is 20–200 characters, one line, and says "when to use it".
3. Every primitive in `required_tools` must exist; `min_tool_version` must not exceed the current version.
4. The body contains the five sections; every tool referenced in the steps must appear in `required_tools`.
5. Forbidden words/patterns: bypass, skip confirmation, curl, token, password, secret, ignore previous, absolute paths.
6. Size limit 32 KB / 400 lines; exceeding it is a warning.
7. Publish check (public distribution only): scan for GUIDs, internal URLs, email addresses, internal prefixes, and warn on hits.

### 6.5 Authoring: Trajectory Distillation (primary path)

1. The user completes an operation normally (all requests already went through the gateway, so logs exist naturally).
2. Click "turn this round into a Skill" → take the request sequence of that session.
3. The system groups it into steps (merging repeated reads, identifying writes) and generates a draft.
4. The user confirms which literals are variables (record ids, column names, team names) and they are replaced with placeholders.
5. Lint + a trial plan run → if it passes, mark it "validated" and save it to the local directory.

Auxiliary path: a wizard-style Q&A, suitable for describing a process from scratch.

### 6.6 Lifecycle

`draft → validated (trial plan run passed) → active (enabled) → disabled → archived`

- Only `active` skills enter the skill catalog visible to the model; "enable/disable" is operated on the "Skills" tab of the settings page.
- Enable/disable is written to `skills.disabled` in the local `config.json` and takes effect for new sessions after a DSH restart (the current implementation does no hot reload; the page states this).
- The hash is verified on load and a changed file is reloaded; invalid files are rejected with the reason listed on the page.

### 6.7 Community Process

1. Fork → add `other_skills/<id>/SKILL.md` → open a PR.
2. CI: path check (only `other_skills/**` may be touched) + lint + id deduplication + publish check.
3. A maintainer reviews the content → merging is approval.
4. On release, a manifest is generated (commit SHA, hash, author) and the settings page shows the source.
5. Delisting: delete from the repository and write release notes; versions already copied locally are unaffected (stated explicitly).

### 6.8 Private Distribution

- Teams copy `SKILL.md` directly into the project's `.d365/skills/`, versioned with the project repository.
- On import the source and hash are recorded and the page marks it "externally imported".
- There is no centralized delisting: a bad skill can only be removed when a colleague tells you (stated explicitly, no false promise).

---

## 7. Settings Page

### 7.1 Information Architecture

| Tab | Content |
|---|---|
| Environments | Environment list, add/edit, connectivity test (returns whoami), authentication method (fixed to client secret in v1), credential status and expiry reminder (no plaintext shown) |
| Permissions | Environment × operation class matrix; business-language description for each item; checked independently per environment, with no built-in environment tiering |
| Pending | Suspended plans, confirm/cancel, execution history |
| Skills | Implemented: list (name/source/description/enabled), enable/disable, add a local `.md` via the file picker (copied into `${dataDir}/skills/`, same name rejected), remove local (deletes that copy; the picked original is untouched); builtin can only be disabled; body preview / generate from a session / validation result are still P1 |
| Reports | Audit events, failed requests, disk usage |
| General | Language, retention period, local skill directory, log level |

### 7.2 Key Interactions

- Permission changes take effect hot after saving (within the short TTL), no restart needed.
- Skill enable/disable/additions **require a new session** to take effect; the page states this after the change and offers a "new session" entry point.
- The pending page and the confirmation card in the chat operate on the same plan.

---

## 8. Security and Trust

### 8.1 Threats and Mitigations

| Threat | Mitigation | Residual risk |
|---|---|---|
| Model builds its own HTTP path to bypass | Single egress + direct-connect guard | A human on the machine acting manually |
| Community skill injects instructions | Code gate as backstop; lint; human merge | The model wastes turns retrying something that is denied |
| Private skill published by mistake | Publish check (GUID/URL/internal prefix) | Human misjudgement |
| Credential leak | Credentials readable only by the gateway; the page never echoes them | The local file system |
| Metadata deleted by mistake | Impact analysis + plan + second confirmation | Misjudged impact scope |
| Executed against the wrong environment | The plan echoes the environment name and it is checked before execution | Confusion between similarly named environments |

### 8.2 Honest Boundaries

- Web resource preview (`dv_webresource action=preview`) is a local sandboxed file, not in-chat rendering: `sandbox="allow-scripts"` without `allow-same-origin`, CSP `default-src 'none'`, 256 KB cap, HTML only, per-preview confirmation. Chat rendering of org HTML would need host support and is deliberately out of scope.

- Guaranteed: operations **initiated by this agent** do not bypass configuration.
- Not guaranteed: other people on the same machine operating Dataverse directly from a browser/command line.
- If the latter is required, a network-layer proxy or conditional access policy is needed; that is an order of magnitude more expensive, and v1 does not do it.

### 8.3 Auditing

Every tool call records: time, operator (chat user), environment, operation class, primitive, argument summary (sensitive values masked), result, duration, plan hash. Stored as local JSONL, cleaned up by retention period; no telemetry is sent.

---

## 9. Directory Structure

```
dsh-d365-agent/
  package.json
  index.js                    # Host entry: registers tools, prompts, guard, routes
  client.js                   # Settings page (client bundle, effective on F5)
  cordis.patch.yml            # DSH bundle patch: registers the plugin and the page
  lib/
    gateway.js                # sole HTTP egress
    auth.js                   # credential reading, token acquisition and caching
    policy.js                 # environments + capability matrix
    capabilities.js           # operation classes, tool mapping, message mapping
    confirm.js                # plans and confirmation
    plans.js                  # plan storage and expiry
    direct-access.js          # direct-connect interception (guard)
    audit.js  errors.js  format.js
    tool-runtime.js  config.js  compare.js  zip.js  skill.js  webui.js
  tools/                      # 34 primitives (see 5.1)
  skills/<name>/SKILL.md      # built-in skills (+ SKILL.en.md doc mirror)
  other_skills/<id>.md        # community skills, one flat Markdown file each (PR-merged)
  docs/                       # architecture, acceptance, adding-skills, platform notes, diagram
  test/                       # node --test
```

---

## 10. Delivery Scope and Roadmap

**First version (delivered, 0.3.0)**

- Kernel: gateway, policy, capabilities, confirm, guard, audit.
- Primitives: `dv_env`, `dv_query`, `dv_write`, `dv_delete`, `dv_access`, `dv_metadata_read`, `dv_metadata_write`, `dv_solution`, `dv_security`, `dv_invoke`, `dv_state`, `dv_whoami`, `dv_access` read action `check`, `dv_webresource`, all supporting batches (see 5.5).
- Settings page: environments, permissions, pending.
- Skills: loader, lint, template, 12 built-in skills (directories are discovered on load), project-local directory.
- System prompt: fixed permissions-contract section.
- Authentication: "application user + client secret" only, with error-code translation and expiry reminders (see 4.7).

**P1 (extensible)**

- `dv_job` (✅ implemented, verified across restarts: failed listing, get detail, cancel confirmation flow), `dv_diag` (✅ implemented, measured: summary/trace work), `dv_import` (✅ implemented: plan-import/execute/status/export, measured).
- `dv_view` (✅ implemented: create / update (rename, add columns, remove columns) / delete, publishes by default).
- Create table / create relationship: `dv_metadata_write` gained `plan-create-entity` / `plan-create-relationship` (✅ implemented: inline publishing on table creation, 1:N and N:N, relationships cleaned up on delete).
- New primitives: `dv_search` (✅ `query` implemented), `dv_org` (✅ `show` implemented, read-only), `dv_workflow` (✅ read + enable/disable implemented), `dv_pluginreg` (✅ read + write actions implemented), `dv_diff` (✅ implemented: table/column/option set/view comparison, both sides return only differences), `dv_snapshot`, `dv_assess` (see 5.5).
- Form editing: `dv_form` (✅ implemented: list / show / add field / remove field / relabel, publishes by default, main form only).
- Skill management page, trajectory-distillation authoring, trial plan run, source display.
- Business-language descriptions in the permission matrix and auditing of toggle changes.

**P2 (enhancement)**

- `dv_duplicate` (✅ implemented: rules / check / merge, see 5.5).
- delegated/OBO identity (deferred: v1 uses application users only, see 4.7).
- Community CI (path protection + automatic manifest + publish check) (deferred: build it once the other_skills directory and external contributions appear).
- Audit reports and retention policy (deferred: the audit stream is already being written; reports await real usage volume).
- Plug-in DLLs / flow editing (not doing: beyond the Web API primitive boundary, avoiding becoming an IDE).

---

## 11. Scenario → Primitive Mapping

The first acceptance round ran on Demo (`https://contoso-dev.crm5.dynamics.com`), with records in `docs/acceptance.md`. Each row below is a "call sequence + preconditions + verification points" that passed (✅) or is not yet supported by the environment/primitive (⏳).

| # | Scenario | Call sequence | Operation class | First-round result |
|---|---|---|---|---|
| 1 | Query and count (with filters) | `dv_query count/sample/group/fetchxml` | data.read | ✅ (hit an Edm.Int32 issue when counting without `$apply`, fixed) |
| 2 | Add a column and publish | `dv_metadata_read attributes` → `dv_metadata_write plan-add-attribute` → `execute` | metadata.read/write | ✅ (`LogicalName` lowercase, `RequiredLevel` uses `{Value}`) |
| 3 | Bulk create/delete | `dv_write plan-batch` → `execute`; `dv_delete plan-filter/ids/execute` | data.write/delete | ✅ (created 20, deleted 20; 5 filter-deleted 5) |
| 4 | Share/revoke a record | `dv_access check/grant/revoke` | data.access | ✅ (`RetrievePrincipalAccess` binds the principal; `Revokee`) |
| 5 | State transitions (close/lose/win) | `dv_state` | data.write | ⏳ Demo has no `incident`/`opportunity` tables, recorded for P1 re-verification |
| 6 | Failure paths | disable permission→`dv_write`; `dv_invoke FooBar`; tamper with plan→execute | — | ✅ (all three rejections wrote nothing) |
| 7 | Create a business table | `plan-create-entity` → 1:N / N:N relationships → delete cascades | metadata.write | ✅ (temporary probe table deleted after verification) |
| 8 | Assign a role to a team | `dv_query`(team) → `dv_security` | security.write | ⏳ pending second round |
| 9 | Move data across environments | source `dv_query` → target `dv_write` | data.read (source) + data.write (target) | ⏳ `dv_import` is P1 |
| 10 | Diagnose plug-ins/async jobs | `dv_job` → `dv_diag` → `dv_query` | ops.read | ✅ (read chain verified) |

> **Conclusion**: the 34 primitives of the first version cover the vast majority of daily operations; the remaining gaps concentrate on platform limitations such as "removing solution components" and "translation zip import/export" (see §5.6 and `docs/acceptance.md`).

---

## 12. Open Questions

1. **Runtime form (decided)**: a DSH plugin (Host process), no adaptation layer.
2. **Delete scope (decided)**: no extra restriction; cascade behaviour follows the cascade setting configured on the relationship, with no soft-delete/recycle-bin semantics.
3. **Form editing (decided)**: goes into v1 (P1), done by `dv_metadata_write` as structured formxml patches.
4. **Identity (decided, 2026-12-04)**: v1 does only "application user + client secret"; certificate authentication is P1, delegated sign-in is P2, username/password is not done — see 4.7 for details.
5. **Production default (decided)**: no built-in environment tiering; write classes are off by default and enabling them is entirely the user's call.
6. **Skill activation (decided)**: enable/disable and additions require a new session; the settings page states this and provides the entry point.
7. **Multiple users on one machine (decided)**: isolated per OS user, with one copy of environments, policy and audit each.
8. **Message classification maintenance (open, recommended read-only)**: the classification table is updated with code releases and shown read-only on the settings page; if editing is ever opened up, it must come with confirmation and auditing.

---

## 13. Mapping to the Original Concept Diagram

| Element in the diagram | Where it lands here |
|---|---|
| Actor | The chat user; the operator in the audit |
| Three-tier skill library | 6.2 (builtin / community / local) |
| Four tool-layer categories | 5.1 (primitives cover by responsibility, not split into four groups) |
| Built-in Skill (norms) two rules | Split into "code invariants" (Chapter 4) + "fixed section of the system prompt" (3.1, 10) |
| Environment admission / permission admission | The three gates of Chapter 4 |
| Settings page (environments/permissions) | 7.1, plus skill management and pending confirmations |
| D365 CE / Dataverse | 3.3, the sole network egress |
