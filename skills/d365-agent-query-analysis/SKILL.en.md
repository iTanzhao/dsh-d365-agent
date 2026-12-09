---
name: d365-agent-query-analysis
description: "Turn a business question into an executable query: OData filters, FetchXML links and aggregates, run the organisation's own view definition, exact server-side counts. Applies to data profiling, view-count disputes, sizing before export."
---

# Queries and data profiling

Read-only: use queries and counts to establish the size and shape of a problem before changing anything.

## When to use

- "How many", "group by status", "what does this data look like" — establish size and shape before proposing changes.
- Cross-table joins and sum/avg/max/group aggregates.
- "The view shows 30 rows, why does the report show 300?" — run the saved view instead of re-writing its filter.
- Sizing before an export: will it exceed 5000 rows, should it be segmented.

## Pre-checks

1. `dv_whoami`: reads are scoped by role and business unit; a count is "rows you can see", not the whole table.
2. Confirm table and column logical names with `dv_metadata_read resource=entities|attributes`; never assemble names from memory. When only a prefix is known, `filter="startswith(LogicalName,'lvo_approval')"` answers "does this table exist" in one call, and `attribute=` reads just that column.
3. For datetime filters, confirm whether the user means local dates or UTC — the two differ by a day.
4. State up front that `dv_query` returns at most 500 rows per call and needs `page` or segmentation beyond that.

## Steps

1. Simple reads: `dv_query action=query`, list only the needed columns in `select`, `top` ≤500. Pass the returned `page` token back verbatim to page; do not build your own paging filter.
2. Exact counts: `dv_query action=count` + `filter` — a server-side aggregate, not limited to 5000.
3. Distributions: `dv_query action=group field=<column>`; up to 500 groups per call.
4. Joins via FetchXML: `<link-entity name="account" from="accountid" to="parentaccountid" alias="p">`. The `alias` is mandatory and must be unique, otherwise columns collide; reference output columns as `alias.column`.
5. Aggregates via FetchXML `aggregate="true"`: `<attribute name="estimatedvalue" alias="total" aggregate="sum"/>`, grouping with `<attribute name="statecode" alias="state" groupby="true"/>`.
6. View definition: `dv_query action=query view="<view name>" entity=<table>` (`view` is a parameter, not an action) executes the saved FetchXML including its own filter and sort. This is the only trustworthy answer to "why is the view count this number".
7. Export: `dv_import action=export entity=<table> select=... filter=... top=...` writes a CSV. Count first, then choose top and segmentation.
8. Cross-check: when `count` and a non-aggregate fetchxml disagree, suspect role scope, a view-level top, or a link-entity fan-out.

## Verify

- The number of aggregate groups equals the number of `group` rows, and the group counts sum to `count`.
- Sample 3 joined rows and confirm the join did not duplicate them.
- The view number matches the count shown at the bottom of the UI view; if not, name the layer that differs (security scope / view top / join).

## Failure and rollback

Read-only, nothing to roll back. Common failures:

- Missing `alias` on `link-entity` → column collision; add the alias.
- `fetchxml` without `entity` → the tool rejects it; add the fetch root logical name.
- An ungrouped column in an aggregate → platform error; make it groupby or drop it from select.
- No rows: rule out scope first, then the filter — time zone and option values (pass numbers, not labels).
- Too much data: do not loop `top=500` to reassemble a table; count first, then segment or export.

## Inputs

`environment`, `entity`, filter (OData or FetchXML), columns, `top` (≤500), aggregate spec, view name, export path.
