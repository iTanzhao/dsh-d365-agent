# Documentation

**English** · [简体中文](README.zh-CN.md)

| Document | English | 简体中文 |
| --- | --- | --- |
| Runtime architecture | [architecture.md](architecture.md) | [architecture.zh-CN.md](architecture.zh-CN.md) |
| Adding your own skill | [adding-skills.md](adding-skills.md) | [adding-skills.zh-CN.md](adding-skills.zh-CN.md) |
| Skill by interview: write a skill from a real delivery | [writing-skills-by-interview.md](writing-skills-by-interview.md) | [writing-skills-by-interview.zh-CN.md](writing-skills-by-interview.zh-CN.md) |
| Acceptance run (0.3.0) | [acceptance.md](acceptance.md) | [acceptance.zh-CN.md](acceptance.zh-CN.md) |
| XrmToolBox tools → skills (0.4.0) | [xrmtoolbox-skills.md](xrmtoolbox-skills.md) | [xrmtoolbox-skills.zh-CN.md](xrmtoolbox-skills.zh-CN.md) |
| Changelog | [../CHANGELOG.md](../CHANGELOG.md) | [../CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md) |

How to read it:

- `architecture.md` explains the gate model, the 34 primitives, the skill system and the settings page. Start here.
- `adding-skills.md` is the user-facing guide: file format, the three skill locations (built-in / community / local), the quality checklist, and how to contribute to `other_skills/`.
- `writing-skills-by-interview.md` is the method: probe the real environment, ask in rounds, convert each answer into a checkable rule, and ship the result as a skill (copy-paste prompt included).
- `acceptance.md` records what was actually run against a live environment, what broke, and what is covered by tests.

Conventions:

- English files are the GitHub-primary versions; `*.zh-CN.md` files are kept in sync.
- Skills ship as `SKILL.md` (Chinese, loaded at runtime) with an English mirror `SKILL.en.md` (docs only, not loaded).
- Keep code identifiers (`dv_*`, capability ids, message names) untranslated in both languages.
