# 安装并启动

Triad Studio 是运行在本机的多模型工作台。推荐使用 macOS、Node.js 24 和桌面版 Chrome。工作台连接你已有的命令行工具，需要联网调用模型。请先确认服务所在地区、账号权限、费用和使用条款。

## 升级已有工作台

1. 等待任务完成或在工作台中停止任务，再回到终端按 `Control + C` 停止旧服务。备份项目目录和 `~/.triad-studio/`，其中包含设置、会话、附件和任务记录。
2. 从 [v0.2.0 发布页](https://github.com/JaneEric/triad-studio/releases/tag/v0.2.0) 的 Assets 下载 `triad-studio.zip` 和 `triad-studio.zip.sha256`，保存在同一目录。校验文件只对应同名附件，不能用于 GitHub 自动生成的 Source code 压缩包。
3. 在下载目录运行 `shasum -a 256 -c triad-studio.zip.sha256`。看到 `triad-studio.zip: OK` 后，解压到一个新目录。用 Git 安装的用户也可以在干净的克隆中切到 `v0.2.0` 标签，保留本地修改。
4. 进入新版的 `package.json` 所在目录，依次运行 `npm ci`、`npm run doctor`、`npm run build` 和 `npm start`。不要复制旧的 `node_modules` 或 `dist`。
5. 打开[本地工作台](http://127.0.0.1:4325/)，检查历史对话、项目路径和访问权限。确认新版正常前保留旧源码和备份。

## 让 Agent 帮你安装

复制下面整段提示词，发给你常用的 AI Agent。能操作本机终端的 Agent 可以直接安装，聊天助手会逐步指导你。Triad Studio 复用本机的命令行登录状态，无需另绑账号。

```text
请帮我在这台 Mac 上安装并启动 Triad Studio。
如果你不能操作我的终端，请一次给我一个步骤，等我反馈后再继续。

1. 优先使用我提供的源码目录。没有源码时，把下面的项目下载到新目录，保留已有文件。
   https://github.com/JaneEric/triad-studio
2. 先读 docs/install.md，检查 Node.js 24、npm、Antigravity CLI（agy）和 Codex CLI（codex）。
   按官方说明补齐缺少的工具，保留已有配置。需要管理员权限时先问我。
3. 用 agy models 查看是否列出 Gemini 和 Claude，用 codex login status 检查登录状态。
   复用已有登录。需要授权时，提示我亲自完成 agy login 或 codex login，完成后再检查。
   不要读取或索要密码、验证码、密钥或登录凭据文件，也不要发送测试任务消耗额度。
4. 在项目根目录依次运行 npm ci、npm run doctor、npm run build、npm start。
   只在本机启动。如果 4325 端口被占用，用空闲端口启动，例如 PORT=4335 npm start。
5. 检查工作台首页和 /api/health，确认服务名是 triad-studio。
   告诉我实际访问地址、模型检查结果、停止和下次启动的方法。若有失败，说明卡在哪一步和怎么解决。
```

安装成功后可以直接[开始第一条对话](usage.md)。想自己安装，请从下面的第 01 步开始。

## 01　准备命令行工具

从 [Node.js 官网](https://nodejs.org/en/download) 安装 24.x，重新打开终端。已有 Node.js 版本管理器的用户可以在仓库根目录运行 `nvm install` 和 `nvm use`。

按 [Antigravity CLI 安装指南](https://antigravity.google/docs/getting-started/?tab=cli) 安装命令行版。运行以下命令，根据提示完成登录。检查模型列表中是否同时有 Gemini 和 Claude。此项目通过 agy 调用 Claude，无需单独安装 Claude Code。

```sh
node -v
npm -v
agy --version
agy login
agy models
```

安装 [Codex CLI](https://developers.openai.com/codex/cli/)，在浏览器完成授权。已有可用版本可跳过第一行。

```sh
npm install -g @openai/codex
codex login
codex login status
```

## 02　安装工作台

取得源码 ZIP 并解压，在包含 `package.json` 的目录打开终端。可以先输入 `cd` 和空格，再把文件夹拖进终端，按回车。Git 用户在克隆的仓库根目录执行相同命令。

```sh
npm ci
npm run doctor
```

看到 Node、构建依赖、调度脚本、agy 和 codex 五项通过后继续。检查只读取本机版本，不能确认账号是否有额度。两个 CLI 都准备好后，也可以直接在源码目录执行 `sh start.sh` 完成安装、检查、构建和启动。

## 03　启动服务

```sh
npm run build
npm start
```

等终端显示 Studio server listening，打开 [本地工作台](http://127.0.0.1:4325/)。保持终端运行。下次直接在同一目录运行 `npm start`。按 Control + C 停止服务，后台任务要先在工作台里停止。

右上角打开「设置」，刷新模型列表，按账号实际支持情况选择模型、思考程度和访问权限，点击「保存设置」。首次运行请保留默认权限。

![设置中的三个模型与默认权限，候选模型仅作示例](images/settings.png)

可以先读[第一条对话](usage.md)，或查看[故障排查](troubleshooting.md)。
