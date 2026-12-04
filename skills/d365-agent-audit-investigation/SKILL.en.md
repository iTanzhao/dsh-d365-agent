---
name: d365-agent-audit-investigation
description: "Trace who changed what and when: single-record timelines, queries by user/operation/window, old→new values, and a rollback plan when one is genuinely needed. Applies to data disputes, accidental edits, compliance evidence."
---

# Audit investigation and targeted rollback

Read-only; rollback stops at producing a plan - execution belongs to `d365-agent-changes` or `d365-agent-bulk-edit`.

## When to use

- "Why did this record change", "who changed it", "what was it before".
- A user's activity over a window, as a list of operations.
- Restoring a field after an accidental edit — a rollback must go through a plan and an approval.
- Compliance evidence: export an operation trail for a time window.

## Pre-checks

1. Confirm auditing is on: `dv_metadata_read resource=attributes entity=<table>` for `IsAuditEnabled`, and table-level `IsAuditEnabled` under `resource=entities`. No auditing means no history — attribute every empty result to this before concluding anything.
2. Authorisation: audit reads are scoped by role and business unit too; you see only what you may see.
3. Window: `hours` defaults to 168 (7 days), max 8760; `top` max 200. Estimate volume before widening.
4. Decide the question: one record's timeline, or a user/window-wide list. Different queries.

## Steps

1. One record: `dv_audit action=history entity=<table> id=<GUID>`, newest first; each row has `operation` (1 create / 2 update / 3 delete) and `changedata`.
2. Read the delta: `changedata` is JSON like `{"changedAttributes":[{"logicalName":"new_amount","oldValue":"100","newValue":"200"}]}`. Create and delete rows carry no per-column detail; only updates do.
3. By user/operation/window: `dv_audit action=query entity=<table> user=<systemuserid> operation=update hours=24 top=50`. Narrow by `user` first, then widen the window; never start with the whole table and the whole year.
4. Aggregate impact: for a set of record ids, call `action=history` per record (≤20 per pass), then summarise which columns were changed by whom and how often.
5. Side context: for share/owner changes, `dv_access action=check` shows current access sources; audit rows do not explain "why access works now".
6. Only if a rollback is requested: build `dv_write action=plan-batch` from `oldValue` (new value = old value). The plan must state which records, which columns, to which point in time, and whether it overwrites later edits. Execute only after approval.

## Verify

- After rollback, re-read the record: the target column equals the old value, and `dv_audit` shows a new update row (the rollback is itself audited, which doubles as evidence).
- The timeline is continuous: audit rows for the record have no unexplained gaps.
- If the answer is "auditing was off", say exactly that; never dress it up as "no changes".

## Failure and rollback

- Auditing disabled: no history, and it cannot be backfilled. Ask the user to enable table and column auditing so future changes are recorded.
- Past the retention period: an empty result is expected; describe the retention policy rather than implying an anomaly.
- A rollback overwrites everything changed after that point: check the column's latest `newValue` first; if it is not the value you are about to restore, stop and ask.
- Deleted records cannot be rolled back from audit: delete rows carry no column data and there is no recycle-bin primitive; recovery is from backup or migrated data.
- Merge operations (`dv_duplicate action=merge`) leave audit rows pointing at the deactivated record — separate them by `objectid`.

## Inputs

`environment`, `entity`, record GUID, user (systemuserid), operation, `hours`, `top`, and whether a rollback plan is wanted (default: report only, change nothing).
