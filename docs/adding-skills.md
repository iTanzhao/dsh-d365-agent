**English** · [简体中文](adding-skills.zh-CN.md)

# Adding a skill

A skill is a Markdown file that tells the model **how to combine the existing
`dv_*` tools** for a recurring job. It is instructions, not code: it cannot
register tools, cannot run scripts, and cannot widen what the environment's
permission matrix allows. If a job needs something the primitives cannot do,
the skill should say so and point at the UI or a solution instead of inventing
a workaround.

This guide covers: the file format, the three places a skill can live, how to
test it, and how to contribute one to this project.

## 1. File anatomy

```markdown
---
name: d365-agent-month-end-close
description: Close the month in a sandbox: freeze config tables, verify trial balances, then promote to UAT. Use before a finance release.
---

# Month-end close

## 适用场景 / When to use
...

## 前置检查 / Pre-checks
...

## 步骤 / Steps
...

## 成功校验 / Verify
...

## 失败与回滚 / Failure and rollback
...
```

Frontmatter is mandatory:

| Field | Rule |
|---|---|
| `name` | unique, lower-case, `d365-agent-` prefix; this is the skill id |
| `description` | when to use it; 20–200 characters; this is what the model routes on |

The body is free Markdown, but the five sections above are what the bundled
skills use and what reviewers expect. Keep steps imperative and name the exact
`dv_*` tool and action for each step — a step that says "use the API" is not
executable.

## 2. Where a skill lives

| Location | Who owns it | How it gets there | Shows up as |
|---|---|---|---|
| `skills/<id>/SKILL.md` | project maintainers | released with the plugin | 内置 built-in |
| `other_skills/<id>.md` | community | pull request, merged after review | 社区 community |
| `<dataDir>/skills/*.md` | you | settings page → 技能 → 添加 / 更新, or copy a file | 本地 local |
| `<dataDir>/skills` list in `config.skills.added` | you | settings page adds the path | 本地 local |

`<dataDir>` is where the plugin keeps its data (`%USERPROFILE%\.d365-agent`
by default, or the DSH profile directory when it already holds data).

If two files claim the same `name`: **local > community > bundled**. A team can
therefore override a bundled skill by dropping a local file with the same id,
without forking the project.

## 3. Turn it on, turn it off

- New skills are discovered at startup. After adding, updating or removing a
  file, **restart DSH**; the settings page shows a reminder.
- The skills tab can enable or disable each skill. Disabling only removes it
  from what the model is offered; it is not a permission gate.
- Bundled skills can be disabled but not removed. Adding a local skill copies the
  picked file into `<dataDir>/skills/`; removing it deletes that copy. The file you
  originally picked is never modified. Community skills live in `other_skills/` in
  the checkout and are never copied.

## 4. Quality bar

Before you share a skill, check:

1. `description` says **when**, not just what (the model routes on this text).
2. Every step names a real `dv_*` tool and action; no invented tools.
3. Writes are plan → confirm → execute. The skill must never call `execute`
   before a person approved the plan, and must not hide the confirmation.
4. Reads come before writes: name the call that proves the starting state.
5. The rollback section distinguishes "undoable with a primitive" from "needs
   the UI / a solution / a person".
6. No secrets, customer names, environment URLs, GUIDs, or internal hostnames.
7. `node --test test/*.test.js` passes, and `node --check` on any file you touched.

The project cannot enforce good judgement in a Markdown file; review is the
only gate, which is why community skills are merged by a person.

## 5. Contributing to the community folder

1. Fork the repository and create a branch.
2. Copy `other_skills/_template.md` to `other_skills/d365-agent-<id>.md`.
3. Fill it in; optionally add `other_skills/d365-agent-<id>.en.md` as the
   English edition (documentation only, not registered).
4. Run the test command above.
5. Open a pull request that changes **only `other_skills/**`**. Changes to
   code, tools or the permission model are out of scope for a skill PR.
6. A maintainer reviews the file in the diff and merges. Merging is the
   approval; the skill is available with the next release.

## 6. Private company skills

Skills that encode internal process should **not** be contributed:

- Put them in the plugin's data directory through the settings page (技能 →
  添加本地技能), so they load on that machine only.
- Or keep them next to the project that needs them, for example
  `<your-repo>/.d365/skills/<id>.md`, and add the path on the machine that runs
  the agent. The plugin does not scan project folders automatically.
- Record where a private skill came from (who wrote it, which process it
  encodes); a contributor's file is not reviewed by the project, so its
  provenance is the team's responsibility.

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| The skill is not listed | no frontmatter, or `name`/`description`/body missing |
| Listed but the model ignores it | `description` does not say when to use it |
| Old content after editing | DSH was not restarted |
| Two skills, same id | priority applies; the loser is hidden — rename one |
| A step fails with `permission-denied` / `not-allowed` | that environment has not enabled the operation class; the skill cannot grant it |
| A step fails with `confirmation-required` | the skill skipped the plan card; rewrite it as plan → confirm → execute |

## 8. A complete minimal example

```markdown
---
name: d365-agent-check-connection
description: Prove an environment is reachable and see which application user and roles the configured credential maps to. Use before any first write in a new environment.
---

# Check a connection

## 适用场景 / When to use
New environment, or after changing the app registration or client secret.

## 前置检查 / Pre-checks
- The environment exists on the settings page and a credential is configured.

## 步骤 / Steps
1. Call `dv_env action=check environment=<key>`; it returns whoami, organization,
   application user and roles, and the effective permissions.
2. If it fails, report the error verbatim: `permission-denied` means the
   credential or the app user's role is wrong, not that Dataverse is down.

## 成功校验 / Verify
- `dv_whoami` returns the same user and organization.
- `dv_query entity=accounts action=count` returns a number (read works).

## 失败与回滚 / Failure and rollback
- Nothing is written by this skill, so there is nothing to roll back.
- Fix credentials on the settings page and restart DSH if the plugin was just
  updated.
```
