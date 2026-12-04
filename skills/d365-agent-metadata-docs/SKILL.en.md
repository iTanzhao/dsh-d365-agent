---
name: d365-agent-metadata-docs
description: "Generate handover documentation from metadata: table and column dictionaries, option set lists, relationships and cascades, form and view inventories, Mermaid ERD. Applies to delivery, handover, and pre-review structure write-ups."
---

# Metadata documentation

Read-only: produces a deliverable structure document and changes nothing.

## When to use

- Delivery or handover needs the environment structure written down for humans.
- A pre-review inventory: which tables, columns, option sets, relationships and views exist.
- An ERD: entities and relationships only, not every column.
- A dictionary for a handful of tables rather than the whole org.

## Pre-checks

1. Scope: which tables (business tables vs everything, `filter=IsCustomEntity eq true` for custom only), system tables yes/no, global option sets yes/no.
2. Language: pick the label language (1033 English / 2052 Simplified Chinese) and keep one language per document.
3. Output: a single Markdown file by default. For Word or Excel, generate the Markdown first and hand it to the local office skill — this skill does not emit Office files.
4. Volume: above 50 tables, split the work; never pull the whole org's metadata into one context.

## Steps

1. Table list: `dv_metadata_read resource=entities` → `LogicalName`, `SchemaName`, `PrimaryIdAttribute`, `PrimaryNameAttribute`, `IsCustomEntity`, `OwnershipType`.
2. Column dictionary: per table `resource=attributes`, adding `MaxLength`, `Precision`, `IsAuditEnabled`, `IsSecured` via `select` as needed. One row per column: logical name, display name, type, required, length/precision, custom flag.
3. Option sets: for each picklist column `resource=option_sets entity=<table> attribute=<column>`; output value/label pairs and mark local vs global.
4. Relationships: `resource=relationships entity=<table>`; record 1:N / N:N, the referencing table and `CascadeConfiguration` (delete/assign/merge cascades). Cascades are the most frequently omitted and most dangerous omission.
5. Forms and views: `resource=forms` (`select=name,type,formactivationstate`) and `resource=views` (`select=name,querytype,isdefault`) — inventory only; never paste full layoutxml into the document.
6. ERD: Mermaid `erDiagram` with logical names, an edge per lookup-bearing relationship labelled 1:N or N:N, and columns limited to primary id, primary name and lookups. Above 30 entities, split by module.
7. Assemble one Markdown file: contents → environment and scope statement → one section per table (columns / option sets / relationships) → appendix (global option sets, cascade summary).

## Verify

- Compare 3 tables against the maker UI: column count, required levels, option value counts.
- Every ERD edge resolves to a `resource=relationships` row.
- No environment URL, account or token appears in the document; refer to environments by alias.
- Paging: when attributes/views returns exactly `top` rows, either continue paging or annotate the scope — silent truncation is a defect.

## Failure and rollback

Read-only. Common issues:

- Labels come out in the wrong language or mojibake: the language code is wrong; re-read with the intended one.
- Calculated/rollup columns show odd types or no length: label them "calculated/rollup" rather than inventing a length.
- Duplicate relationships: querying 1:N from both sides shows pairs; deduplicate by `ReferencingEntity`.
- Managed and unmanaged mixed together: tag each table with its source solution, otherwise the reader cannot tell what is safe to change.

## Inputs

`environment`, table scope (list or `IsCustomEntity eq true`), language code, include global option sets, ERD required, output directory.
