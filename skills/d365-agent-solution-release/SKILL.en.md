---
name: d365-agent-solution-release
description: "Move customisations from one environment to the next: import preview, export, import, check the import job, publish per entity, then sample-verify. Applies to dev→sit→uat→prod solution releases and regression checks."
---

# Solution release

This skill moves and publishes solution packages only; moving business records is `d365-agent-migration`.

## When to use

- Customisations (tables, columns, forms, views, web resources, plug-in steps, workflows) must move to the next environment.
- A pre-release rehearsal: which tables/columns are missing in the target, which dependencies did not travel.
- An import failed halfway and you need the job error, missing dependencies, then a retry.
- A successful import that still needs publishing and sampling.

## Pre-checks

1. `dv_env` connectivity plus `dv_whoami` on both sides; confirm source and target are not swapped — the most expensive mistake here.
2. `dv_solution action=list` / `action=show solution=<unique name>`: version, managed flag, publisher prefix.
3. `dv_solution action=components solution=<unique name>`: are components complete, anything missing (`plan-add-components` takes type + id per component).
4. `dv_assess action=plan solution=<unique name> source=<dev> target=<sit>`: a MetadataId-level structural rehearsal listing missing tables and columns. It is **not** a Solution Checker — it does not predict data errors or validate logic. Say this to the user explicitly.
5. Check whether the target already holds an older package of the same solution: a re-import overwrites the unmanaged layer, so confirm nobody hand-edited the target.

## Steps

1. Structural drift (optional): `dv_diff action=compare source=<dev> target=<sit> entity=<comma list>` for type/required/length/option drift. The goal is "the package lands cleanly", not "both sides identical".
2. Export: `dv_solution action=export solution=<unique name> file=<path>.zip`. Unmanaged by default; pass `managed=true` for a managed package (it lands in the target's managed layer). Export needs the `solution.write` capability.
3. Import: `dv_solution action=import file=<path>.zip overwrite=false`. `overwrite=true` clobbers unmanaged customisations in the target — leave it off unless the user explicitly asks and a backup exists.
4. Follow the job: import is submitted asynchronously and the tool returns the `ImportJobId` when the service provides it (otherwise find the latest one with `dv_job action=list type=203 state=all`); then `dv_job action=get id=<ImportJobId>` and read `error` on failure.
5. Publish: `dv_solution action=publish entities=["account","new_x"]` publishes exactly those entities. `publishAll=true` is an organisation-wide publish — only on explicit request.
6. Verify: re-run `dv_diff`; `dv_query` sample the key tables; `dv_metadata_read` confirm the new columns, views and forms.

## Verify

- The import job is `succeeded` and `dv_solution action=show` on the target reports the expected version.
- Key tables/columns/views/web resources exist and `dv_metadata_read` reports the same types as the source.
- Sample records are readable and writable; at least one new column returns a non-empty value if data came along.
- The publish scope covers the entities that changed, otherwise users will not see the update.

## Failure and rollback

- Three common import failures: missing dependency (another solution was not installed first), missing option value, managed-layer conflict. Work from the job `error`, add the dependency, retry. Never force `overwrite=true` to get past it.
- 16 MB limit: larger packages must be imported in the UI; the tool rejects them.
- Rollback: re-importing the previous zip only restores **what that package contained**; it does not delete components added later, and it does not restore data or overwritten hand edits. A real rollback needs those components removed and the data restored separately. Managed solutions cannot be deleted by this plug-in — a person must do that.
- Publishing is immediately visible to every user: state the blast radius (which entities, who sees the change) before executing.
- An import overwrites unmanaged customisations and the target's hand edits cannot be recovered — that is why `overwrite` defaults to false.

## Inputs

`source`, `target`, solution unique name, zip path, version, whether `overwrite` is permitted, entities to publish, tables to sample afterwards.
