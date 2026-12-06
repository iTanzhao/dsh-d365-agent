---
name: d365-agent-migration
description: "Move business records from one environment to another (dev→sit→uat→prod): check structural differences first, then migrate in batches and verify by sampling. Applies to moving master data, configuration tables and sample data."
---

# Cross-environment record migration

Align the structure first, then move the data; never start by writing to the target.

## 1. Preparing both sides

1. `dv_env action=check` to confirm both source and target are reachable; `dv_whoami` to see identity and roles on both sides.
2. Structure comparison (can pair with the `d365-agent-metadata-compare` skill): same entity names, same column names, identical option set values.
3. Fill in missing columns/options on the target first (`dv_metadata_write`); otherwise the migration fails or silently drops data.

## 2. Selecting data

- Use `dv_query action=query select=...` and select only the columns needed; confirm the size first with `action=count`.
- Excluded by default: audit and computed columns such as `createdon`, `modifiedon`, `createdby`, `modifiedby`, `*_base`.
- When keeping primary key GUIDs, an existing record with the same GUID **fails on the primary key** (there is no automatic overwrite/skip): use `action=upsert` to overwrite, or drop the ids that already exist and say so in the plan.

## 3. Writing in batches

1. `dv_write action=plan-batch`, at most 1000 records per batch; watch single-record size for large fields/long text.
2. The plan shows a preview of the first few records; confirm the batch count, how existing ids are handled, and the missing-lookup strategy with the user.
3. `action=execute`; the default is **`onError=abort`** (stop at the first failure) — pass `onError=continue` explicitly to run the whole batch, then reconcile counts.
4. Do not scramble parent-child records: parents before children; amount/rollup columns may be recalculated — verify after migration.

## 4. Verification

- Compare `action=count` on the target against the source (field-by-field for at least 3–5 sampled records).
- With business validation/plug-ins in place, note that writes may trigger synchronous plug-ins and produce side effects.
- Many-to-many (N:N) relationships are not migrated by this plug-in; handle them in the UI or separately.
