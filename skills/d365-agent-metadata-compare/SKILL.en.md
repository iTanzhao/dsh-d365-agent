---
name: d365-agent-metadata-compare
description: "Compare table structure, columns, option sets and views between two environments, and output a side-by-side diff plus risk recommendations. Applies to pre-release checks, confirming naming/type drift while troubleshooting, and assessing solution import impact."
---

# Cross-environment metadata comparison

Read-only; do not modify either side. The goal is one diff table a human can read directly, plus a one-line risk conclusion.

## 1. Baseline

1. `dv_env list` to confirm the environment keys; `dv_whoami` to confirm both sides are reachable.
2. Pin down the comparison scope: entity names, column scope (all or specified), whether option set values are included, whether views/forms are included.

## 2. Collection

- Entities: `dv_metadata_read resource=entities name=<entity>` on both sides; compare logical name, entity set name, custom/managed flag, primary key.
- Columns: `resource=attributes entity=<entity>`; compare logical name, type, required level, max length, precision, custom flag.
- Option sets: `resource=option_sets entity=<entity> attribute=<column>`; compare value by value (flag same value with a different label too).
- Views: `resource=views entity=<entity>`; compare the column set and the filter differences in fetchxml (read the key differences only, do not paste the whole XML).

## 3. Output

Sort into a table across four buckets: "consistent / only in A / only in B / defined differently"; for defined differently, state which dimension differs (type, required, value domain).

## 4. Risks and recommendations

- Different type/precision: the import may convert silently or fail; align first.
- Missing option set values: writes on the target side fail (invalid argument); add the values first.
- Missing columns: importing the solution on the target creates columns, but that changes the environment structure and needs the standard release flow.
- Naming drift (two names for one business concept): do not rename automatically; list it in the conclusion and let a human decide.
- The conclusion gives evidence and impact only; do not make the release decision for the user.
