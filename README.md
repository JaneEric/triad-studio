# Triad Studio

[English](README.en.md) · [下载 v0.3.0](https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0) · [更新履历](CHANGELOG.md) · [安装与升级](docs/install.md) · [使用指南](docs/usage.md) · [故障排查](docs/troubleshooting.md)

**把常用的 AI 命令行工具放进同一个本地工作台。** 一个 CLI 就能开始。你也可以让 Gemini 梳理需求、Claude 评审方案、Codex 修改项目，再从同一段对话查看命令、文件变化和结果。

![Triad Studio v0.3.0 的角色分工页，示例配置中 Gemini 统筹、Claude AGY 评审、Codex 执行](docs/images/settings.png)

## 从 v0.2.0 升级，有什么变化？

| 你想做的事 | v0.3.0 的用法 |
| --- | --- |
| 在 Windows 上启动 | 双击 `start.bat`。macOS 和 Windows 也都可以运行 `npm run studio` |
| 只用一个 CLI，或换个工具负责执行 | 在「设置 → 本地 CLI」连接工具，再到「角色分工」拖拽分配统筹、顾问和执行。顾问可关闭 |
| 应对额度不足 | 在「额度与备用」设置阈值和备用顺序。每轮最多接力一次，写入策略变化时先确认 |
| 只为这一轮换个模型 | 点击输入框下方的模型选择器，调整执行 CLI、模型、推理强度或顾问。成功发送后恢复默认 |
| 快速看懂执行经过 | 连续命令折叠成组，保留失败计数，展开可查看详情 |
| 每个工作日检查项目 | 通过侧栏或 `⌘K` / `Ctrl+K` 创建定时任务。默认只读，工作台服务需保持运行 |

[逐项对比 v0.2.0 与 v0.3.0](CHANGELOG.md) · [查看代码差异](https://github.com/JaneEric/triad-studio/compare/v0.2.0...v0.3.0)

## 快速开始

准备 **Node.js 24+、npm 和至少一个已登录的 CLI**。工作台自带调度脚本，无需另装插件。首次安装依赖需要联网。

1. 从 [GitHub Release](https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0) 下载 `triad-studio.zip`，解压到新目录。**从旧版升级**时先停止任务与服务，备份项目和用户主目录下的 `.triad-studio`。
2. 在含有 `package.json` 的目录打开终端，运行以下命令。Windows 也可双击 `start.bat`。

```sh
npm run studio
```

3. 保留终端，打开 [本机工作台](http://127.0.0.1:4325/)。在「连接本地 CLI」中点击 **Link**，确认角色与权限。
4. 选一个测试目录，试着问「只读查看这个项目，告诉我启动入口、测试命令和最值得先看的三个文件」。退出前先停止运行中的任务，再在终端按 `Ctrl+C`。

![新对话首页，包含代码开发、数据分析、自媒体脚本和 UI 评审四种预设](docs/images/new-chat.png)

*截图来自隔离的演示环境。可用模型、额度和权限以你的 CLI 与账号为准。*

### 让 Agent 帮你安装

```text
请帮我安装或升级 Triad Studio v0.3.0。无法操作终端时，请逐步指导我。
优先使用我提供的源码，否则从 https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0
下载 triad-studio.zip 和同名 .sha256 校验文件，核对后解压到新目录。保留旧目录和用户数据。
阅读 docs/install.md，检查 Node.js 24+、npm 和我已安装的 AI CLI。需要登录时由我本人完成。
不要读取或索取任何凭据，不发送模型测试任务。只在本机运行 npm run studio。
检查首页和 /api/health 的 service 是否为 triad-studio，告诉我访问地址、如何连接 CLI 及停止服务。
```

## 可连接哪些工具？

13 个接入选项覆盖 12 种 CLI。Antigravity 中的 Gemini 和 Claude 共用一个命令，独立的 Gemini CLI 和 Claude Code 可以分别连接。

| 工具 | 本机命令 |
| --- | --- |
| Antigravity Gemini、Claude AGY | `agy` |
| OpenAI Codex、Claude Code、Gemini CLI | `codex`、`claude`、`gemini` |
| Qwen Code、Kimi Code、WorkBuddy | `qwen`、`kimi`、`codebuddy` |
| GitHub Copilot CLI、Cursor Agent、OpenCode | `copilot`、`cursor-agent` 或 `agent`、`opencode` |
| Trae CLI、iFlow CLI | `traecli` 或 `trae`、`iflow` |

不同版本对登录检测、只读模式、推理强度、额度和流式输出的支持各有差异。按 `⌘K` / `Ctrl+K` 可查看已安装的 Skills 与 MCP，或预览并导出脱敏诊断。

## 权限与开发

工作台监听本机 `127.0.0.1`，复用各 CLI 的登录状态，无需在工作台填写 API Key。CLI 可能向服务商发送项目内容并消耗额度。普通执行任务可写项目，定时任务需单独授权写入。请先检查权限，避免暴露本机端口。

[权限与数据](docs/privacy.md) · [安全报告](SECURITY.md) · [参与贡献](CONTRIBUTING.md) · [发布流程](docs/RELEASE.md)

运行 `npm run site` 可在 [本机预览介绍页](http://127.0.0.1:4390/) 和交互示例。静态站点与工作台服务独立运行。

[MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
