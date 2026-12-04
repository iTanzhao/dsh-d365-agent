# Community skills

This folder holds skills contributed by people outside the core project. Each
skill is **one Markdown file** here; nothing is compiled and no code runs.

## Add a skill

1. Copy `_template.md` to `<your-skill-id>.md` (for example `d365-agent-month-end-close.md`).
2. Fill in the frontmatter (`name`, `description`) and the five sections.
3. Run the checks locally: `node --test test/*.test.js`.
4. Open a pull request that touches only `other_skills/**`. The reviewer reads
   the file in the diff; merging is the approval, and the skill ships with the
   next release.

## Rules

- `name` must be unique, lower-case and prefixed `d365-agent-`.
- `description` is the routing signal: say **when** to use it, 20–200 characters.
- A skill may only call `dv_*` tools that already exist. It cannot request new
  permissions, new tools, or scripts; if the work needs a missing primitive,
  open an issue instead.
- No secrets, customer names, environment URLs, GUIDs or internal hostnames.
- Prefer the five sections used by the bundled skills: 适用场景 / 前置检查 /
  步骤 / 成功校验 / 失败与回滚 (English equivalents are fine).
- English mirror is welcome but optional here: `other_skills/<id>.en.md` is
  documentation only and is not registered as a separate skill.

See [`docs/adding-skills.md`](../docs/adding-skills.md) for the full guide
([简体中文](../docs/adding-skills.zh-CN.md)).
