# XrmToolBox tools → dsh-d365-agent skills: selection and landing plan

> Status: landed (alpha 0.4.0) · 2026-12-04
> Scope: leading tools from the XrmToolBox plugin catalogue (<https://www.xrmtoolbox.com/plugins/>, 521 tools at the time of writing)
> Outcome: nine new bundled skills, listed in §4

## 1. Conclusion

XrmToolBox's value is that it turns repeated Dataverse chores into fixed procedures — exactly what a skill encodes. But only the part where the primitives allow read → write → read-back deserves a skill.

Filtering by downloads × repeatability × primitive closure × cost of mistakes leaves nine clusters: bulk data, query profiling, plug-in triage, solution release, access review, column blast radius, metadata documentation, audit investigation, web resource publishing. Everything else either has no primitive (ribbon diff, auto-number, recycle bin), duplicates an existing skill (structural compare, data migration), or should not be automated on someone's behalf (bulk workflow execution).

One rule runs through every skill: **when a primitive cannot do it, the "Failure and rollback" section says "not possible, use the UI"**. No workaround theatre. A skill's credibility comes from honest edges, not from breadth.

## 2. Selection criteria

A tool earns a skill when it satisfies all four:

1. **Repeatable** — a recurring procedure, not a one-off designer session. Ribbon Workbench fails this; bulk updates pass.
2. **Closed loop** — read, write and read-back all exist as primitives.
3. **Preventable** — the mistake is expensive but can be defused by counting, previewing and backing up first. Encoding those steps is the skill's whole value.
4. **Not a one-liner** — if a single `dv_invoke` does it safely, no skill is needed.

Three verdicts: ✅ ready · 🟡 partially covered (the gap must be stated in the skill) · ✗ not doing it.

## 3. Matrix

Downloads are approximate totals from the catalogue page, for ordering only.

### 3.1 Data and query

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| FetchXML Builder | 1.08M | Build fetch queries, aggregates, joins | `dv_query` fetchxml/group/count | ✅ | `query-analysis` |
| FetchXml Tester | 180K | Run a fetch and inspect rows | `dv_query` fetchxml | ✅ | same |
| FetchXML/View Record Counter | 310K | Count rows in a view | `dv_query` view/count | ✅ | same; the only trustworthy view number |
| Bulk Data Updater | 423K | Bulk-update columns by condition | `dv_write` plan-batch | ✅ | `bulk-edit` |
| Bulk Delete | 84K | Delete by condition | `dv_delete` plan-filter | ✅ | same; no restore primitive |
| Export to Excel | 302K | Export to a spreadsheet | `dv_import` export (CSV) | 🟡 | CSV only; Excel via the local office skill |
| SQL 4 CDS | 419K | Query/update with SQL syntax | none | ✗ | no SQL endpoint; express it in OData/FetchXML |
| Data Transporter | 386K | Move records between environments | `dv_query` + `dv_write` | ✅ | already covered by `d365-agent-migration` |
| DataImport++ | 77K | CSV import | `dv_import` | ✅ | already covered by `d365-agent-migration` |
| Recycle Bin | 214K | Restore deleted records | none | ✗ | deletes are irreversible — state it |

### 3.2 Metadata and documentation

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| Metadata Browser | 316K | Browse tables/columns/relations | `dv_metadata_read` | ✅ | folded into `metadata-docs` |
| Metadata Document Generator | 129K | Generate dictionaries | `dv_metadata_read` | ✅ | `metadata-docs` |
| ERD Creator | 260K | Draw an ER diagram | relationships + Mermaid | ✅ | same |
| Attribute Usage Inspector | 205K | Which artefacts use a column | forms/views/workflow/chart/pluginreg | ✅ | `field-usage` |
| Attribute Manager | 267K | Edit column properties | `plan-update-attribute` | 🟡 | no schema name, type or delete |
| Attribute Editor | 250K | Single-column editor | same | 🟡 | same |
| Clone Field Definitions | 243K | Copy a column to another table | read + `plan-add-attribute` | 🟡 | a rebuild, not a clone; references do not follow |
| Option Set Editor | 89K | Edit option sets | `plan-add-options` | 🟡 | append only; existing values immutable |
| Auto Number Manager | 198K | Configure auto-numbering | no write primitive | ✗ | `autonumberformat` is read-only |
| Alternate Key Manager | 46K | Create alternate keys | `keys` read-only | ✗ | no create primitive |
| System Customization Comparer | 77K | Compare two environments | `dv_diff` | ✅ | already covered by `d365-agent-metadata-compare` |
| Easy Translator | 299K | Batch-translate labels | `dv_translate` | 🟡 | tables and columns only |
| Iconator | 241K | Swap entity icons | no mapping write | ✗ | icon = web resource + metadata mapping |

### 3.3 Forms, views and UI

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| View Designer | 287K | Edit view columns/filters | `dv_view` update | 🟡 | add/remove/rename columns only |
| View Layout Replicator | 242K | Copy a layout across views | `dv_view` add/remove | 🟡 | same, one view at a time |
| FormXml Manager | 199K | Edit form XML | `dv_form` (main form, fields/labels) | 🟡 | complex layout stays in the UI |
| Form related tools | 190K | Form bulk operations | same | 🟡 | same |
| SiteMap Editor | 244K | Edit navigation | `sitemap` read-only | ✗ | no write primitive |
| Ribbon Workbench | 514K | Command bar customisation | none (ribbon diff) | ✗ | diff unreadable/unwritable here |
| Chart Editor | 276K | Edit charts | `dv_chart` read-only | ✗ | designer out of scope |
| Dashboard Transfer | 191K | Move dashboards | `dv_dashboard` read-only | ✗ | same |
| WebResources Manager | 416K | Edit and publish scripts | `dv_webresource` list/get/create/update/publish | ✅ | `webresource-maintenance`; no delete/rename |
| PCF Builder / Early Bound / TypeScript | 494K | Generate code scaffolding | none | ✗ | code generation is not this plug-in's job |

### 3.4 Security

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| Role Editor / Compare Security Roles / Role Replicator | 161K | Edit, compare, copy roles | `dv_security` | ✅ | `security-review` |
| Access Checker | 188K | Who can access this record | `dv_access` check | ✅ | record level only, not the full inheritance chain |
| Users,Team and Security Role Report | 242K | User/role reporting | `dv_security` user-roles/who-has-role | ✅ | same |
| FLS Bulk Updater | 116K | Bulk column-level security | `dv_fieldsecurity` grant/revoke | 🟡 | per column; no profile creation or bulk profile edit |

### 3.5 Solutions and ALM

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| Solution Transfer Tool | 313K | Export/import solutions | `dv_solution` + `dv_assess` | ✅ | `solution-release`; unmanaged export |
| Asynchronous Solution Import | — | Watch import progress | `dv_job` type=203 | ✅ | same |
| Solution Components Mover | 196K | Add components to a solution | `plan-add-components` | 🟡 | add only, no removal |
| Solution Checker | — | Static analysis | `dv_assess` | 🟡 | MetadataId-level check only; not equivalent |
| Solution History | 180K | Import history | `dv_job` only | 🟡 | job records, no versioned history |
| Solution Layers Explorer | 88K | Who overrode a component | none | ✗ | no layer read primitive |
| Managed Solution Deletion | — | Delete a managed solution | none | ✗ | destructive by design |
| Assembly Recovery Tool | — | Recover an assembly DLL | none | ✗ | no assembly upload/download |
| Environment Variable Manager | 82K | Edit environment variables | record-level `dv_write` | 🟡 | values yes; definition schema is metadata |
| Delta steps between environments | 207K | Compare plug-in steps | `dv_pluginreg` ×2 | 🟡 | read and compare manually |

### 3.6 Triage and audit

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| Plugin Registration | 675K | Register/edit steps | `dv_pluginreg` | ✅ | `plugin-troubleshooting` |
| Plugin Trace Viewer | 609K | Read trace logs | `dv_diag` | ✅ | same |
| Audit Center | 145K | Query the audit trail | `dv_audit` query | ✅ | `audit-investigation` |
| Audit Explorer | 85K | Single-record timeline | `dv_audit` history | ✅ | same |
| Audit History Extractor | — | Export audit trails | `dv_audit` + CSV | ✅ | same |
| Audit History Rollback | — | Restore fields from audit | `dv_write` plan-batch | 🟡 | plan only, never automatic |

### 3.7 Other

| Tool | DL | Typical action | Primitives | Verdict | Notes |
| --- | --- | --- | --- | --- | --- |
| NN Relationship manager | 270K | Create/delete N:N relations | `plan-create-relationship` | 🟡 | create yes, delete no |
| Scripts Finder | 215K | Which forms use a script | forms formxml search | 🟡 | no index; per-table reads |
| User Settings Utility | 260K | Bulk personal settings | `dv_query` usersettings | 🟡 | readable; editing others' settings is risky |
| Bulk Workflow Execution | — | Run workflows in bulk | `dv_invoke` | ✗ | triggers business logic and notifications |
| Portal / Power Pages tools | — | Portal configuration | none | ✗ | entirely different API surface |
| Access Team templates | — | Configure access teams | none | ✗ | no primitive |

## 4. The nine new skills

| Skill | Tools | Why it earns a skill | Primitives | Explicitly out of scope |
| --- | --- | --- | --- | --- |
| `d365-agent-bulk-edit` | Bulk Data Updater, Bulk Delete, Record Counter | Daily work with the highest cost of error | `dv_query` count/sample, `dv_write` plan-batch, `dv_delete` plan-filter | deletes irreversible; calculated/rollup columns unwritable |
| `d365-agent-query-analysis` | FetchXML Builder, FetchXml Tester, Record Counter | Every discussion starts with "how many, what shape"; view numbers need the real view | `dv_query` query/fetchxml/group/count/view | 500-row cap per call; export is CSV |
| `d365-agent-plugin-troubleshooting` | Plugin Registration, Plugin Trace Viewer | "Saved but nothing happened" is the most common ask | `dv_pluginreg`, `dv_diag`, `dv_job`, `dv_org` | no assembly upload; no org tracing toggle |
| `d365-agent-solution-release` | Solution Transfer, Components Mover, async import | High-risk repeated flow; rehearsal + job tracking prevent most incidents | `dv_assess`, `dv_solution`, `dv_diff`, `dv_job` | unmanaged export only; cannot delete managed solutions |
| `d365-agent-security-review` | Role Editor, Compare Security Roles, Access Checker, report | Wrong access answers are expensive; needs read-before-write | `dv_security`, `dv_access`, `dv_fieldsecurity` | cannot impersonate users; no profile creation |
| `d365-agent-field-usage` | Attribute Usage Inspector, Attribute Manager, Clone Field Definitions | Renames break forms and flows when references are unknown | `dv_metadata_read/write`, `dv_workflow`, `dv_pluginreg` | no delete, type change or schema rename |
| `d365-agent-metadata-docs` | Metadata Document Generator, ERD Creator, Metadata Browser | Handover necessity, and read-only is the safest kind | `dv_metadata_read` (all resources) | no Office output; no UI rendering |
| `d365-agent-audit-investigation` | Audit Center, Audit Explorer, Audit History Extractor | Disputes need an evidence chain, not a guess | `dv_audit`, `dv_access`, `dv_write` (plan) | delete/merge rows cannot be rolled back |
| `d365-agent-webresource-maintenance` | WebResources Manager | Shared scripts have a large blast radius; backup and publish discipline pay off | `dv_webresource`, `dv_metadata_read` forms | no delete/rename; ribbon diff unreadable |

Every skill ships as `SKILL.md` (Chinese) + `SKILL.en.md` (English), with the same five sections: When to use / Pre-checks / Steps / Verify / Failure and rollback, plus Inputs.

## 5. What we deliberately did not build

**Primitive gaps.** Ribbon diff, sitemap, charts and dashboards, auto-numbering, alternate keys, solution layers, assembly upload/download, recycle bin — all separate platform message families with no tool today. The most valuable thing a skill can do there is state "this step belongs to the UI" instead of inventing a plausible detour. "Cannot do it, here is the right place" beats a half-wrong recipe.

**Actions an agent should not own.** Bulk workflow execution, managed solution deletion, editing other users' personal settings, mass notifications — the business consequence sits with a person. These get previews and inventories, not automation.

## 6. Maintenance conventions

- New skill: create `skills/<name>/SKILL.md` (+ `SKILL.en.md`); the loader discovers it, no code change needed.
- Every skill states what it cannot do. Review that section first, the steps second.
- When a primitive gains a capability (column delete, ribbon diff), update the boundary paragraphs of the matching skill — otherwise the skill starts lying.
- Boundaries with existing skills: structural diffs → `metadata-compare`; record moves → `migration`; single-record writes → `changes`. The nine above each own one narrow job.
