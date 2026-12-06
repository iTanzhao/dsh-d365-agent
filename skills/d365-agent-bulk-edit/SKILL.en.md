---
name: d365-agent-bulk-edit
description: "Bulk update or bulk delete records by condition: count and sample first, snapshot old values, plan in batches, execute, then reconcile failures row by row. Applies to data fixes, status backfills, test data clean-up, delete-by-filter."
---

# Bulk update and bulk delete

Handles 20+ homogeneous edits and conditional deletes. For a single record use `d365-agent-changes` instead.

## When to use

- One table, the same columns, the same change, 20+ records.
- The record set is defined by a condition, not by ids the user typed.
- You need the size before deciding whether to do it at all.
- Cleaning up data by condition, knowing deletes cannot be undone.

## Pre-checks

1. `dv_whoami`: confirm the environment key and identity; deletes only touch what your role and business-unit scope can see.
2. `dv_query action=count` with the exact same `filter`: get the true size first.
3. `dv_query action=sample top=10`: look at real rows, not just counts. Stop and ask if the sample shows unexpected states.
4. `dv_metadata_read resource=attributes entity=<table>`: check column type, required level, and whether the column is calculated or a rollup (both refuse writes), plus the option set range.
5. Before touching money, state or owner columns: `dv_pluginreg action=steps entity=<table> message=Update` to see which synchronous plug-ins will fire and describe the side effects up front.

## Steps

1. Fix the set: OData `filter` for simple cases; `dv_query action=fetchxml` for cross-table conditions (always pass `entity` = the fetch root). fetchxml results are truncated by `top` (max 500) — page or segment for large sets.
2. Snapshot: `dv_query action=query select=<id,changed columns,modifiedon>` with the same filter, `top=500` and page through. Keep `id → old value`; this is the only basis for rollback.
3. Plan: updates via `dv_write action=plan-batch`, `records=[{id, values}]`, max 1000 per batch. Deletes via `dv_delete action=plan-filter` (same filter, `max` defaults to 5000); the plan returns the count plus 10 sample ids.
4. Wait for confirmation: state row count, target columns, 3 old→new samples, error policy, and whether cascades apply. Only then `action=execute`.
5. Execute with the returned `planId`; record the planId and the failure detail.
6. Failures: the default is `onError=abort` (stop at the first failure); pass `onError=continue` explicitly to run the whole batch. Read each error — required field, option value out of range, lookup target missing, plug-in exception. Four causes, four fixes.

## Verify

- Count unchanged after the update (unless the filter depends on the changed column — then recompute and explain the delta).
- Sample 5 rows and read the columns back; `modifiedon` has moved.
- Zero failures, or every failure explained.
- After a delete, count with the same filter is 0, and no child rows disappeared unexpectedly (check the relationship cascade settings).

## Failure and rollback

- Changed your mind: cancel the plan or let it expire (10 minutes); an expired planId is rejected.
- Partial success is not idempotent: use the planId to isolate the failed ids and rerun only those.
- Rollback an update: build the reverse `plan-batch` from the step-2 snapshot. Plug-in, workflow and audit side effects cannot be rolled back — say so.
- Rollback a delete: not possible. There is no recycle-bin or restore primitive; recovery is from backup, a previous migration or the user. That is why the delete plan must include count + sample.
- Calculated, rollup and formula columns cannot be written even though they appear in attributes — exclude them and explain.

## Inputs

`environment`, `entity`, selection (`filter` or `fetchxml`), columns and new values, batch size (≤1000), `onError` (default abort), and whether cascade deletes are acceptable.
