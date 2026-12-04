---
name: d365-agent-field-usage
description: "Check the blast radius before changing a column: which forms, views, flows, charts and plug-in steps reference it; then change display name, required level, length or option values, or rebuild a column definition elsewhere. Applies to column governance, renames, adding options, cloning fields."
---

# Column usage and change

Find out who depends on a field before touching it. Whole-table structural diffs belong to `d365-agent-metadata-compare`.

## When to use

- Before changing a display name, required level, length, precision or description — know who references the column.
- Before adding option values — check local vs global option set and how many bindings exist.
- Copying a column definition to another table (the plug-in rebuilds it from the source definition; it does not clone).
- Deciding whether a column can be deleted (this plug-in cannot delete it — give the right guidance).

## Pre-checks

1. `dv_metadata_read resource=attributes entity=<table> name=<column> cast=<type metadata>`: type, required level, `IsCustomAttribute`, calculated/rollup, global option set binding.
2. `IsCustomAttribute=false` and shipped in a managed solution: an edit will be overwritten on the next upgrade — say so first.
3. Pin down what changes: display name, description, required level, length and precision are within `plan-update-attribute`; schema name, type and deletion are not.
4. Before adding options, `resource=option_sets` to confirm local vs global; a global change affects every bound table.

## Steps

1. Forms: `dv_metadata_read resource=forms entity=<table> select=name,type,formxml` (formxml is not in the default select), then search the formxml for the column logical name to learn which forms and controls use it.
2. Views: `resource=views entity=<table> select=name,layoutxml,fetchxml` and search all three places — display columns, filter conditions, sort order.
3. Flows and rules: `dv_workflow action=list entity=<table>` (category 0 workflow / 2 business rule / 4 business process flow), then `action=show id=<GUID> raw=true` and search for the column. Branching conditions are the most likely breakage.
4. Charts and dashboards: `dv_chart action=list entity=<table>` and `dv_dashboard action=list`, then `action=show` and search the definition.
5. Plug-ins and integrations: `dv_pluginreg action=steps entity=<table>` — if the column is in `filteringattributes`, changing it fires that step.
6. Relationships: `resource=relationships entity=<table>` to confirm whether the column is a lookup; a lookup column cannot freely change type.
7. Execute the change:
   - Display name / description / required / length / precision: `dv_metadata_write action=plan-update-attribute` → `action=execute`.
   - New option values: `action=plan-add-options labels=["123|Label"]`, values unique within 1..1e9.
   - Copy to another table: read the source definition, then `action=plan-add-attribute` to rebuild it (SchemaName needs a publisher prefix, alphanumerics only).
8. Publish: `dv_form` / `dv_view` writes publish by default; for pure metadata use `dv_solution action=publish entities=[<table>]`.

## Verify

- Re-read `resource=attributes` for the new definition and `resource=option_sets` for the new value.
- `dv_query action=group field=<column>` surfaces the new option value once data exists.
- Forms and views open correctly in the UI — this plug-in cannot render them, so ask the user to confirm.
- After switching required to Required, warn that existing blank rows are not backfilled and later writes will fail.

## Failure and rollback

- Out of scope (no primitive): deleting a column, changing the schema name or type, deleting or editing existing option values, unbinding a global option set. These belong to the maker UI or a solution — say so, do not improvise.
- Required level is reversible with `requiredLevel=None`; deleting a column is not.
- Once business data uses an option value it can only be deactivated, never revalued — plan values with headroom and never reuse one.
- Managed column edits are overwritten on upgrade: announce before, record after in the handover notes.

## Inputs

`environment`, `entity`, column logical name, attributes and new values, new option values (value + label), whether to publish, and for a copy: target table and target SchemaName.
