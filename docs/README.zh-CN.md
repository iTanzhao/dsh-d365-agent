# 文档

[English](README.md) · **简体中文**

| 文档 | English | 简体中文 |
| --- | --- | --- |
| 运行时架构 | [architecture.md](architecture.md) | [architecture.zh-CN.md](architecture.zh-CN.md) |
| 添加自己的技能 | [adding-skills.md](adding-skills.md) | [adding-skills.zh-CN.md](adding-skills.zh-CN.md) |
| 验收记录（0.3.0） | [acceptance.md](acceptance.md) | [acceptance.zh-CN.md](acceptance.zh-CN.md) |
| XrmToolBox 工具选型与技能（0.4.0） | [xrmtoolbox-skills.md](xrmtoolbox-skills.md) | [xrmtoolbox-skills.zh-CN.md](xrmtoolbox-skills.zh-CN.md) |
| 变更日志 | [../CHANGELOG.md](../CHANGELOG.md) | [../CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md) |
| 架构图（五页） | [d365-agent.drawio](d365-agent.drawio) | — |

怎么读：

- `architecture.zh-CN.md` 讲准入模型、34 个原语、技能体系与配置页，从这里开始。
- `adding-skills.zh-CN.md` 是写给使用者的指南：文件格式、三个技能位置（内置 / 社区 / 本地）、质量清单、怎么往 `other_skills/` 贡献。
- `acceptance.zh-CN.md` 记录真实环境里跑过什么、坏了什么、哪些由测试兜底。
- 架构图共五页：运行时路径、原语表、准入与确认、写操作时序、技能体系。

约定：

- 英文文件是 GitHub 主版本；`*.zh-CN.md` 与它保持同步。
- 技能发布为 `SKILL.md`（中文，运行时加载）与英文对照 `SKILL.en.md`（只作文档，不加载）。
- 两种语言都保留代码标识（`dv_*`、能力 id、消息名）不翻译。
