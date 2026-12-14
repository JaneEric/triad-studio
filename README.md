# Triad Studio

[English](README.en.md) · [安装指南](docs/install.md) · [第一条对话](docs/usage.md) · [权限与数据](docs/privacy.md) · [故障排查](docs/troubleshooting.md)

**三个模型，一个工作台。** 你和 Gemini 说需求，Claude 帮你判断设计和架构取舍，Codex 在本地项目里改代码、跑检查。每个项目的对话、命令和结果都在同一个窗口里。

![Triad Studio 官网与交互示例，使用虚构的作品集项目演示三模型协作](docs/images/overview.png)

## 试一个日常任务

> 我想把作品集首页做得像本摄影杂志。大图要有冲击力，也要让人知道下面还有作品。先帮我想清楚布局，再动手改，最后检查一下图片路径和导航。

Gemini 根据请求选择处理方式。它可以直接回答、单独请求 Claude 建议、安排 Codex 执行，或先评审再实现。最后一种路径还会把执行报告交回 Gemini 复核。你可以继续补充要求、查看命令或停止正在执行的任务。

## 快速开始

面向 macOS 桌面。准备 Node.js 24、[Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) 和 [Codex CLI](https://developers.openai.com/codex/cli/)。先用 `agy login` 和 `codex login` 登录，用 `agy models` 确认 Gemini 和 Claude 可用。模型能力、计费和地区限制取决于你的账户。

在源码目录中运行以下命令。

```sh
npm ci
npm run doctor
npm run build
npm start
```

打开 [127.0.0.1:4325](http://127.0.0.1:4325/)，在设置中核对模型和权限。点击「新对话」，选一个已有项目，或只填名称，首次发送时会在 `~/Documents/Triad Studio/` 下建目录。也可使用 `sh start.sh` 一键执行上述四步。

**请先在空目录试用。** 工作台服务只监听本机，无多用户认证。默认允许 Codex 写入项目，请为需要保护的项目切换到只读。任务日志与附件保存在 `~/.triad-studio/`，模型请求可能将上下文发送给服务提供方。不要暴露服务端口或提交凭据。详见[安全说明](SECURITY.md)。

## 官网和开发

- `npm run site` 构建并在 [4390 端口](http://127.0.0.1:4390/) 预览官网。示例为本地回放，不调用模型。
- `npm run build:site` 生成独立静态官网和文档。Git 仓库中会附上当前提交的源码 ZIP 和 SHA-256。解压版不含 Git 历史，重建官网时隐藏下载按钮。
- `npm run typecheck` 检查类型和 UI 规范。首次测试安装浏览器 `npx playwright install chromium`，再执行 `npm test`。
- 工作台支持简体中文、英语、繁體中文（台灣、香港）。安装文档与官网以简体中文为主。

[参与贡献](CONTRIBUTING.md) · [版本记录](CHANGELOG.md) · [发布清单](docs/RELEASE.md)

## 许可

[Oliver Chen](https://github.com/JaneEric) 与 Triad Studio 贡献者的原创代码采用 [MIT](LICENSE)。品牌、字体、第三方图标和依赖见[第三方声明](THIRD_PARTY_NOTICES.md)。本项目独立开发，未获相关模型厂商背书，不附带模型、CLI、订阅或额度。
