---
name: d365-agent-your-skill-id
description: One sentence on when to use this skill and what it produces.
---

# Your skill title

<!-- Copy this file to <your-skill-id>.md (no leading underscore) and fill in.
     Files starting with "_" are templates and are not registered. -->

## 适用场景 / When to use

- The situation this skill is for, and what it is deliberately not for.

## 前置检查 / Pre-checks

- Which `dv_*` calls prove the starting state (structure, permissions, record counts).
- What to do when a check fails.

## 步骤 / Steps

1. Read what you are about to change first (`dv_metadata_read`, `dv_query`).
2. For writes, always go plan → confirm → execute; never call `execute` before
   a person approved the plan.
3. Say which writes go through `dv_metadata_write` / `dv_write` / `dv_solution`
   and in what order.

## 成功校验 / Verify

- The calls that prove the change landed (read back, count, publish, whoami).

## 失败与回滚 / Failure and rollback

- How to tell a partial failure from a clean one.
- What can be undone with a primitive, and what needs the UI or a solution.
- What to report to the person instead of guessing.
