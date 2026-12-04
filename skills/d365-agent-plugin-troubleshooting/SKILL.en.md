---
name: d365-agent-plugin-troubleshooting
description: "Diagnose an automation that did not fire or threw after save: check step registration and filtering attributes, then trace logs and async jobs, and only then change registration. Applies to plug-in, workflow and async job failures."
---

# Plug-in and async job troubleshooting

Mostly read-only; registration changes come last and must be read back afterwards.

## When to use

- "The save succeeded but nothing happened", or "it threw an error nobody understands".
- Deciding between: step not registered, step disabled, filtering attributes missed the column, synchronous stage threw, async job failed.
- Two environments behave differently and you suspect a registration delta.

## Pre-checks

1. `dv_org action=show`: read the plug-in tracing setting. 0 off, 1 exception only, 2 all. With 0, "no log" does not mean "did not run".
2. `dv_pluginreg action=steps entity=<table> message=<Create|Update|Delete>`: is there a step, is it enabled, which stage (10 pre-validation / 20 pre-operation / 40 post-operation), which mode (0 sync / 1 async).
3. Read `filteringattributes`: empty means any column change fires it; a list means only those columns do. A missed column is the most common cause of "saved but did not run".
4. `dv_job action=list state=failed`: rule out the async side first.

## Steps

1. Registration: `dv_pluginreg action=assemblies` → `action=types assembly=<name>` → `action=steps`; `action=step id=<step GUID>` for stage, filtering attributes, configuration and images.
2. Trigger: create a minimal test record with `dv_write action=create` (required columns only), change one target column, read it back. Keep the id to `dv_delete` afterwards. Never create test rows in read-only or production-sensitive tables.
3. Logs: `dv_diag action=trace entity=<table> message=<message> hours=1`, or by `correlationId` when known; `action=detail id=<log id>` for the full exception and duration.
4. Read it: the first line of `exceptiondetails` is usually the real error; `messageblock` shows the inputs; `performanceexecutionduration` reveals timeouts.
5. Async side: `dv_job action=get id=<job id>` for the error text; `dv_diag action=summary` for failures grouped by type — this separates "sync plug-in threw" from "async step or workflow failed".
6. Decision table:
   - Step exists and is enabled, no trace at all → filtering attributes miss the changed column, or message/stage mismatch.
   - Trace present with a non-empty `exceptiondetails` → logic error inside the plug-in; work from the exception text.
   - Sync step succeeded, async job failed → the problem is downstream.
   - Environments differ → align both sides in `dv_pluginreg`: filtering attributes, stage, mode, rank, images.
7. Only if registration must change: `dv_pluginreg action=update-step` (`rank`, `filteringattributes`, `configuration`) or `action=set-step-state`. Show before → after and wait for approval; disabling beats deleting.

## Verify

- Reproduce the write: the trace shows the expected step with no exception, and the async job succeeds.
- Re-read the step with `action=step`: filtering attributes, state and stage match the plan.
- The test record is cleaned up, or you say where it remains.

## Failure and rollback

- A wrong `filteringattributes` silently stops the step from firing, with no error. Record the original value first; rollback is writing it back.
- Deleting a step cannot be undone (re-registration must rebuild rank and images). Disable instead.
- Trace logs are size- and retention-limited. Empty logs with tracing on probably mean the step never ran — go back to step 1.
- This plug-in cannot upload or update assemblies: re-deploying a DLL must happen in the UI or the Plugin Registration tool. Say so; do not look for a workaround.

## Inputs

`environment`, `entity`, `message`, plug-in type fragment, `correlationId`, `hours` (≤168), whether creating a test record is acceptable.
