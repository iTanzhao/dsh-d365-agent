# 文档

[English](README.md) · **简体中文**

| 文档 | English | 简体中文 |
| --- | --- | --- |
| 运行时架构 | [architecture.md](architecture.md) | [architecture.zh-CN.md](architecture.zh-CN.md) |
| 验收记录（0.3.0） | [acceptance.md](acceptance.md) | [acceptance.zh-CN.md](acceptance.zh-CN.md) |
| XrmToolBox 工具选型与技能（0.4.0） | [xrmtoolbox-skills.md](xrmtoolbox-skills.md) | [xrmtoolbox-skills.zh-CN.md](xrmtoolbox-skills.zh-CN.md) |
| 变更日志 | [../CHANGELOG.md](../CHANGELOG.md) | [../CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md) |
| 架构图（两页：运行时 + 原语表） | [d365-agent.drawio](d365-agent.drawio) | — |

怎么读：

- `architecture.zh-CN.md` 讲准入模型、34 个原语、技能体系与配置页，从这里开始。
- `acceptance.zh-CN.md` 记录真实环境里跑过什么、坏了什么、哪些由测试兜底。
- 架构图是一页视图：第 1 页是运行时路径，第 2 页是原语表与操作类。

约定：

- 英文文件是 GitHub 主版本；`*.zh-CN.md` 与它保持同步。
- 技能发布为 `SKILL.md`（中文，运行时加载）与英文对照 `SKILL.en.md`（只作文档，不加载）。
- 两种语言都保留代码标识（`dv_*`、能力 id、消息名）不翻译。
