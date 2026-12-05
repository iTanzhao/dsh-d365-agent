# Write a Skill by Interviewing the Real Environment

> Audience: anyone building a local skill for their agent.
> Core claim: **do not gather every requirement first and then write.** Run against the real environment, let the unknowns surface, and turn each answer into an executable step.

## Why a questionnaire does not work

The hard part of a skill is not its format, it is the **decision path**: what counts as a trigger, where the approver comes from, which column is authoritative, which schema version is live. Those only emerge from real data and rework.

```
S0 lock the scenario (3 questions only)
  → S1 read-only probing (failures are data)
    → S2 turn "I don't know" into three question types
      → S3 validate against one real record
        → S4 translate complaints into rules
          → S5 write the five-section body
            → S6 acceptance on the real system → back to S2
```

## S0 Ask only three decisive questions

| Question | What it decides |
|---|---|
| Who uses it, in what scenario? | read-only explanation vs. data changes |
| How far may writes go? | confirmation cards, rollback section |
| Where is the source of truth? | whether business meaning can be read instead of guessed |

Never open with a 20-field questionnaire.

## S1 Probe read-only; a failure is information

`dv_whoami`, `dv_metadata_read`, `dv_query`. In this case the org rejected `$filter` on `EntityDefinitions` (400), which forced a key-path lookup — later the skill's "cannot read table/column" branch. A lookup that only resolves through `fetchxml` became another branch.

**Ask of every failure: should this sentence become a failure branch in the skill?**

## S2 Split unknowns into three types

1. **Business rules** — how does the engine decide? Ask the user, or read the source (one approval-step handler explained a flag nobody could guess).
2. **Version differences** — which schema is live? Have the user name the newest environment, then decide with rule-table counts + attribute lists, never from a local clone.
3. **Tool gaps** — are the existing tools enough? If not, fix the plugin; do not teach workarounds.

Each question carries your guess plus one line to confirm.

## S3 Validate with one real record

Ask for one record GUID from the UI and produce the report. Feedback becomes rules:

| User said | Rule written back |
|---|---|
| "not detailed: what is each step, when does it fire, who approves" | the report must answer trigger, step list, approver source |
| "if the name is English, keep it English" | record names stay verbatim |
| "drop the 4 things you need me to confirm" | uncertainty does not belong in the body |

## S4 Three rework principles

1. Translate every complaint into a checkable rule ("no logic column names in the body", "options as display label (code)").
2. Never write what you could not verify; put it in a technical footnote, not a cliffhanger.
3. Every step gets a verification action (re-read, count, hash); otherwise "done" is undecidable.

## S5 Five-section body

| Section | Requirement |
|---|---|
| When to use | one paragraph, routable |
| Pre-checks | tool + decision condition per line |
| Steps | tool + `action` + arguments; writes are plan → confirm → execute |
| Verify | executable checks, never "verify correctness" |
| Failure and rollback | separate "the tool can undo it" from "UI/solution only" |

Plus: an evidence line (`table.column` or `file:line`) after each conclusion, and explicit version branching.

## S6 Acceptance, then feed the gaps back

Read-only first; for writes, start with one record and watch the number of confirmation cards, the per-row result, and the re-read. Write every new pitfall back into the skill.

## If the tool is not enough, change the tool

`plan-batch` could not change relationships, so swapping five step approvers produced six cards. Fix order: confirm it is a tool gap → extend `plan-batch` with `links`, make `execute` run records then links behind one card, add tests → add the "one approval" hard rule to the skill.

A skill must not teach users to work around a tool limit.

## Anti-patterns

- Opening with a questionnaire.
- Logic column names as business language.
- "Please double-check" without a checklist.
- "Probably / usually" as a fill-in.
- Shipping without a restart and an acceptance run.
- Appending new sections on every rework instead of deleting superseded ones.

## Copy-paste prompt

```
Write a local skill for <agent> covering <scenario>.
1. Ask only 3 decisive questions first (scenario, write boundary, source of truth).
2. Then probe read-only in the real environment; failures are data.
3. Each round, split unknowns into business rules / version differences / tool gaps, each with your guess.
4. I will give you one real record to validate; turn my complaints into checkable rules.
5. Five sections: when to use, pre-checks, steps, verify, failure and rollback; tool + action per step, evidence line per conclusion.
6. If a tool is missing, fix the tool first and say so; never write a workaround into the skill.
```
