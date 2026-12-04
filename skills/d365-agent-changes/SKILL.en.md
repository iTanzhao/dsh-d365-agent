---
name: d365-agent-changes
description: "The general flow for making changes in Dataverse: read the structure first, then plan, execute after confirmation, publish and verify. Applies to every write operation — adding columns, changing display names, adding option values, editing views, changing permissions, deleting records."
---

# Dataverse change flow

Follow the steps in order; do not skip any. A write always goes "prepare → confirm → execute → verify".

## 1. Read, then change

1. `dv_whoami` to confirm identity, organization and permission scope; stop first if the identity is wrong.
2. `dv_metadata_read` to read the target structure (resource=entities/attributes/views/forms/option_sets).
3. Read records (`dv_query`) only when actually needed, and estimate the blast radius first with `dv_query action=count`.

## 2. Plan and confirmation

- Structure changes: `dv_metadata_write action=plan-*` produces a plan → explain the plan content and impact to the user → `action=execute` after the user approves.
- Record writes: `dv_write` (a single record pops a confirmation; for batches run `action=plan-batch` first, then `execute`).
- Deletes: `dv_delete`. Check references first (`dv_metadata_read resource=relationships`) and state that cascades delete child records automatically per the relationship settings; delete-by-condition goes through a `plan-filter` preview (match count + sample ids) before execute.
- Permissions: `dv_security` reads without confirmation, writes with confirmation.

## 3. Verification is mandatory after execution

- Structure: re-read once with `dv_metadata_read` and confirm the new column/option/view column exists.
- Records: sample 3–5 rows with `dv_query` and confirm the values are correct; after a batch, reconcile the target count.
- Publishing: publish the affected entity by default (`dv_solution action=publish`); never run PublishAllXml without a reason.

## 4. Common pitfalls

- New columns do not appear on forms/views automatically; add them separately; view columns can use `plan-view-columns`.
- Option values cannot be changed by ordinary users once written; columns inherited from a global option set cannot take local values.
- Before deleting records, confirm no flow/plug-in depends on them; count first for large deletes.
- Metadata plans are valid for 10 minutes; prepare a new one after expiry; the plan hash is bound to the execution environment and cannot be reused across environments.
- Form XML is out of scope for this plug-in v1; edit forms in the UI.
