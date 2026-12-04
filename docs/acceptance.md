**English** · [简体中文](acceptance.zh-CN.md)

# P0 Acceptance Checklist v0.1

> Purpose: prove the P0 skeleton is usable with real scenarios, and replace the placeholder table in `docs/architecture.md` §11 with the real one.
> Rule: a scenario "passes" only when all of these hold at once — result correct, error readable, audit traceable, permissions not bypassed.

## 0. Prerequisites

- Environment: `Demo` (`https://contoso-dev.crm5.dynamics.com`, the default environment).
- Capabilities (Settings → Permissions → Demo): at least `data.read`, `data.write`, `data.delete`, `metadata.read`, `metadata.write`, `data.access`; toggle scenarios 5 and 6 as needed.
- Identity: `dv_whoami` returns organization, application user, roles — this is also the evidence for 4.7 "test connection".
- Record the baseline: put the output of `git log --oneline -1` and `dv_env list` into "Execution record" at the end.

## 1. Query (`dv_query`)

| Step | Call | Expected |
|---|---|---|
| 1a | `dv_query` count `accounts` | Returns a number, no $select-related 400 |
| 1b | `dv_query` query `accounts` select `name,accountnumber,modifiedon` orderby `modifiedon desc` top 10 | At most 10 rows, all columns present; a missing column is named in the error |
| 1c | `dv_query` fetchxml: `createdon` within the last 7 days, `aggregate count` | Aggregate result does not contradict 1a |

**Pass**: the three outputs share the same structure; the paging continuation field works; error messages read like a human wrote them (name the table/column/cause).

## 2. Metadata (`dv_metadata_read` / `dv_metadata_write`)

| Step | Call | Expected |
|---|---|---|
| 2a | `dv_metadata_read` attributes `account` | Lists columns; if the prefix is unknown, read the publisher first to confirm the custom prefix (e.g. `new_` or `cr…`) |
| 2b | `dv_metadata_write` plan-add-attribute `account`, schemaName `<prefix>_acceptance_note`, type string | Returns planId; the plan summary covers table, column, type, publish impact |
| 2c | Tampering: with the planId, enlarge maxLength before executing → should be rejected with `confirmation-mismatch` | No metadata changed |
| 2d | `dv_metadata_write` execute the original plan (publish=true) | Column created and published |
| 2e | `dv_metadata_read` attributes `account` again | New column present, type/length match |

**Pass**: the confirmation card shows "old value → new value"; tampering is rejected; the column is readable immediately after publish. Leftover cleanup goes under "Pending cleanup" (column deletion is a P1 primitive).

## 3. Bulk data (`dv_write` / `dv_delete`)

| Step | Call | Expected |
|---|---|---|
| 3a | `dv_write` plan-batch: create 20 `account` records, name=`dsh-acceptance-01…20` | Total 20, first 5 samples, no failure predicted |
| 3b | `dv_write` execute (onError=continue) | Per-record results, 20/20 succeeded or failure causes readable |
| 3c | `dv_query` count `accounts` filter `startswith(name,'dsh-acceptance-')` | Exactly 20 |
| 3d | `dv_delete` ids: the 20 ids | One batch delete, no per-record calls |
| 3e | `dv_query` count as above | 0 |
| 3f | Create 5 more, then `dv_delete` plan-filter: filter=`startswith(name,'dsh-acceptance-')` | Returns plan id, match count, sample ids; nothing deleted |
| 3g | `dv_delete` execute planId | Deletes what matches at execution time, reports success/failure counts; `dv_query` count is 0 again |

**Pass**: one plan, one confirmation; failure details are locatable; delete-by-id carries its own confirmation, delete-by-filter must preview (count + sample ids) before execute, and aborts if the recomputed count exceeds the cap.

## 4. Record permissions (`dv_access`)

| Step | Call | Expected |
|---|---|---|
| 4a | `dv_query` systemusers (pick a real colleague, not an application user) | Has id and domainname |
| 4b | `dv_access` action=check: record=one test account, principal=that colleague | "no direct share access" |
| 4c | `dv_access` action=grant `ReadAccess` to that colleague | Takes effect after confirmation |
| 4d | check again | `ReadAccess` |
| 4e | `dv_access` action=revoke | After revoke, check returns to "no direct share access" |

**Pass**: check output answers "why can't they see it" directly; actions are audited.

## 5. State transitions (`dv_state`)

| Step | Call | Expected |
|---|---|---|
| 5a | `dv_query` query `incidents` top 1 (or create a test case first) | Get an id |
| 5b | `dv_state` close-incident (or win opportunity) | Confirmation card states the irreversible point and the closing semantics |
| 5c | `dv_query` that record's statecode | Closed (resolved) / opportunity won |

**Pass**: state messages a generic update cannot do go through the primitive; the confirmation card spells out the business consequence.

## 6. Failure paths (policy / confirmation / classification)

| Step | Action | Expected error |
|---|---|---|
| 6a | User turns off `data.write` on the config page → call `dv_write` | `permission-denied` + hint (the model only reminds, never edits the matrix) |
| 6b | Restore `data.write` | Works again |
| 6c | Unregistered message: `dv_invoke` message=`FooBar` | `message-unclassified`, nothing executed |
| 6d | Stale plan: create a plan, tamper with its file, then execute | `plan-invalid` (content differs from creation time), no write |
| 6e | Stale plan (real wait): create a plan, wait >10 minutes, then execute | `plan-invalid` (expired) |

**Pass**: all four error kinds are a structured code plus a Chinese hint; no writes before or after the failure. (`hint` is now appended as the second line of the error message, visible to the model.)

## Verdict and record

Fill in one row per completed scenario:

| # | Scenario | Result | Evidence (key output/error code) | Issue |
|---|---|---|---|---|
| 1 | Query | ✅ | `count` with filter returned 0 after the `$apply` fix; sample/group/FetchXML fine | None |
| 2 | Metadata | ✅ | Added column `new_AcceptanceNote` (plan-mx8l4v6s-52fa8127) → published → `attributes` shows `new_acceptancenote`; the `$select` restrictions on `entities`/`option_sets` were fixed | None |
| 3 | Bulk | ✅ | Created 20 → deleted 20; created 5 → `plan-filter` previewed 5 → deleted 5; count 20→0 and 5→0 | None |
| 4 | Permissions | ✅ | check no access → grant `ReadAccess` (204) → check `ReadAccess` → revoke (204) → check no access; test account deleted | None (3 API shapes fixed) |
| 5 | State | ⏭ Skipped | The Demo org has no `incident`/`opportunity` table (query 404) | Logged for P1 |
| 6 | Failure paths | ✅ | Turned off data.write → `dv_write` rejected; usable after restore; `dv_invoke FooBar` → rejected; tampered plan file → execute rejected and count still 0 | Hint-in-error-message change pending restart |

**Overall pass condition**: scenarios 1–4 must all pass out of the 6; 5 and 6 may pass with an issue logged (into P1). Once passed, replace §11 of `docs/architecture.md` with this section.

## Execution record

- Baseline: `git log --oneline -1` = `f1582f7 chore: baseline v0.1.0`.
- Environment: Demo `https://contoso-dev.crm5.dynamics.com`, application user Contoso-D365-App, roles System Administrator + System Customizer.
- Cleanup: scenario 3's `dsh-acceptance-*`, `dsh-filter-*` and scenario 4's `dsh-share-01` are all deleted; scenario 2's test column `new_AcceptanceNote` is left in the org (remove it via the P1 column-deletion flow if unwanted).
- Product bugs fixed this round: `count`'s `$apply`; `EntityDefinitions` only supporting `$select`/`$filter`; global option sets addressed by name path; `RequiredLevel` must be a `{Value}` object; the API shapes of the three `dv_access` actions (unbound + entity reference Target + `Revokee`); `RetrievePrincipalAccess` returning the string `"None"`; error messages now automatically carry a "Hint:" hint (readable by the model directly in the tool result).
- Scenario 6 evidence: 6a after turning off `data.write`, `dv_write create` was rejected (`permission-denied`); 6b fine after restore; 6c `dv_invoke FooBar` rejected (`message-unclassified`); 6d plan `plan-mx8mbzzl-9f2e5469` execute rejected after its file was modified (`plan-invalid`), `count startswith(name,'dsh-six-')` still 0.
