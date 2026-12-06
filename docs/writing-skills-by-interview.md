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
3. **Tool gaps** — are the existing tools enough? If not, **do not invent a procedure**: raise "there is no tool for this step" as a question and let the user decide whether to accept the limit, take another route, or defer.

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

## Where the skill lives: bundled or local

Decide this before writing — the wrong home drags the wrong tests along.

| | Bundled skill | Local skill |
|---|---|---|
| Audience | shipped with the plugin to everyone | you (or one environment) |
| Location | repo `skills/<id>/SKILL.md`, with `SKILL.en.md` beside it | `<data dir>/skills/<name>.md`, a single file |
| Extra work | listed in `README`, `CHANGELOG`, counted by the skill tests, English mirror required | nothing in the repo, no counts, no mirror |
| Upgrade | change the repo, cut a release | overwrite that `.md` |

`<data dir>` resolves in this order (`resolveDataDir` in `lib/config.js:23`): `D365_AGENT_HOME` → `DSH_PROFILE_DIR/d365-agent` (only if that folder holds `config.json` or `secrets.json`) → `~/.d365-agent`. Name the file `<name>.md` to match the frontmatter `name`; the plugin keys on the frontmatter, not the filename.

Check it landed: list skills through the plugin and expect `source: local`, not `bundled`; the settings page's local-skills list should show it too. The session's skill catalog is built when the session starts, so refresh or restart once after installing.

**The trap this came from**: a skill meant for one environment was first dropped into the repo's `skills/` (bundled), and then the "every bundled skill ships an English mirror" assertion was relaxed so it could be Chinese-only — the test was changed instead of the skill being put in the right place. The test is simple: does this skill ship to everyone with the plugin? If not, it is local.

## When the tool is not enough, stop and say so

The person writing the skill is not necessarily the person maintaining the plugin. When a tool cannot do something, the right move is to **stop and turn it into a question the user can answer** — not to change code, and not to invent a workaround in the skill:

- Name the missing step: "there is no `dv_*` action for this; I can read the GUID but not its name."
- Offer the routes you can see and ask which one: "A accept the limit and report GUIDs; B use a different query that can read names; C skip it this time."
- Once the user picks, **write that pick as an explicit branch in the skill** (including the stop condition when it is impossible). Never leave it as "probably fine".

In the reference case `plan-batch` could not change records and relationships in one submission; the maintainer later added `links`. The skill author only did the three things above — said what was impossible, got "change records first, handle relationships separately", and wrote that branch into the body. Upgrading the tool is the maintainer's follow-up, not a hidden precondition of the skill.

**A skill must not teach users to work around a tool limit** (no "just confirm row by row"). Either state "this is a current limit, needs a person", or document the alternative the user explicitly chose.

## Anti-patterns

- Opening with a questionnaire.
- Logic column names as business language.
- "Please double-check" without a checklist.
- "Probably / usually" as a fill-in.
- Shipping without a restart and an acceptance run.
- Appending new sections on every rework instead of deleting superseded ones.
- Treating a tool gap as "the skill author should go change the plugin" — they are not the maintainer and should not be responsible for it; the right move is to stop, explain, and let the user decide.

## Copy-paste prompt

```
Write a local skill for <agent> covering <scenario>.
1. Ask only 3 decisive questions first (scenario, write boundary, source of truth).
2. Then probe read-only in the real environment; failures are data.
3. Each round, split unknowns into business rules / version differences / tool gaps, each with your guess.
4. I will give you one real record to validate; turn my complaints into checkable rules.
5. Five sections: when to use, pre-checks, steps, verify, failure and rollback; tool + action per step, evidence line per conclusion.
```
