# Documentation

**English** · [简体中文](README.zh-CN.md)

| Document | English | 简体中文 |
| --- | --- | --- |
| Runtime architecture | [architecture.md](architecture.md) | [architecture.zh-CN.md](architecture.zh-CN.md) |
| Acceptance run (0.3.0) | [acceptance.md](acceptance.md) | [acceptance.zh-CN.md](acceptance.zh-CN.md) |
| XrmToolBox tools → skills (0.4.0) | [xrmtoolbox-skills.md](xrmtoolbox-skills.md) | [xrmtoolbox-skills.zh-CN.md](xrmtoolbox-skills.zh-CN.md) |
| Changelog | [../CHANGELOG.md](../CHANGELOG.md) | [../CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md) |
| Diagram (two pages: runtime + primitives) | [d365-agent.drawio](d365-agent.drawio) | — |

How to read it:

- `architecture.md` explains the gate model, the 34 primitives, the skill system and the settings page. Start here.
- `acceptance.md` records what was actually run against a live environment, what broke, and what is covered by tests.
- The diagram is the one-page view: page 1 is the runtime path, page 2 is the primitive table with capability classes.

Conventions:

- English files are the GitHub-primary versions; `*.zh-CN.md` files are kept in sync.
- Skills ship as `SKILL.md` (Chinese, loaded at runtime) with an English mirror `SKILL.en.md` (docs only, not loaded).
- Keep code identifiers (`dv_*`, capability ids, message names) untranslated in both languages.
