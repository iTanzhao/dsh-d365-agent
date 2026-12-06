---
name: d365-agent-security-review
description: "Answer who can see and change what: direct user roles and privilege depth, cross-environment role comparison, record-level AccessRights masks, column-level security. Does not expand team inheritance or attribute access sources (see the boundaries section). Applies to access reviews, pre-onboarding checks, pre-release security diffs."
---

# Access and security review

Mostly read-only; granting is the last step, and every grant is read back to confirm the effective access.

## When to use

- "Why can this user not see that record", "what exactly can this user do".
- Cross-environment: are sit and prod roles identical, did anything drift before a release.
- Before adding a person, look at the current state instead of piling privileges on top.
- Column-level security: who can read a sensitive column.

## Pre-checks

1. `dv_whoami`: identity first. Reading roles and privileges needs the `role.admin` capability (off by default). A refusal means the environment's settings page has not enabled it — ask the user to switch it on there; do not work around it.
2. Name the principal: `domainname` (or GUID) for users, unique name for roles, roleid GUID when names repeat per business unit.
3. Business-unit hierarchy drives scope: depth basic = own records, local = business unit, deep = unit and children, global = organisation.
4. Teams do grant inherited access, but this plug-in lists **direct roles only** and does not expand team membership; if the user has team-based access, the conclusion must say "teams not counted".

## Steps

1. User side: `dv_security action=user-roles user=<domainname>`; then `action=who-has-role role=<name|GUID>` to list the users and teams holding a role.
2. Role side: `dv_security action=roles` (filter if needed) → `action=role-privileges role=<name|GUID>`. Privilege name **and** depth together decide what is possible.
3. Cross-environment: run `role-privileges` on both sides, align by privilege name, and report three buckets — source only, target only, same name with a different depth. Translate each difference into "who gains what", never just paste lists.
4. Record level: `dv_access action=check entity=<table> id=<GUID> principalId=<user or team GUID>` for the **effective AccessRights mask**; it does not return the source (owner / share / team are not distinguishable).
5. Column level: `dv_fieldsecurity action=list` → `action=check user=<GUID>` for effective read/create/update on a secured column. The column must have field security enabled or `grant` fails with 0x8004f508.
6. If it must change: prefer `dv_security action=assign-role` over `add-privileges`. Adding privileges individually only accumulates rights. Every write gets a plan first: who, which role, what depth, what blast radius.

## Verify

- Re-read `user-roles` / `role-privileges` to confirm the change; re-check column level with `dv_fieldsecurity action=check`.
- Every difference in the comparison has a cause: not carried over, historical, or a deliberate environment difference.
- State the boundary: this plug-in cannot log in as another user, so the conclusion is "accessible by configuration", not "the user can actually open that record".
- Can answer: direct roles, role privileges and depth, cross-environment role diffs, field-security configuration and column permissions, record-level AccessRights mask.
- Cannot answer: merged team inheritance, access-source attribution (owner/share/team), field-vs-record cross checks, or what a user actually sees.

## Failure and rollback

- Duplicate role or team names → an ambiguous error; retry with the GUID.
- Removing a role takes access away immediately: confirm the role's exclusive privileges are not someone's only path, otherwise add the new role before removing the old one.
- `add-privileges` cannot un-grant what it added; revoke precisely with `remove-privileges` and explicit names, never by swapping the whole role.
- Role changes never enter a recycle bin: record the pre-change role list and privilege snapshot in your reply — that is the only rollback basis.

## Inputs

`environment`, user (domainname or GUID), role (name or GUID), the other environment for comparison, record GUID for record-level checks, secured column for column-level checks, whether writes are allowed (read-only by default).
