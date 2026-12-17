# 安装并启动

准备 Node.js 24 或更高版本、npm 和至少一个可用的 AI 命令行工具。可以先启动工作台，再按照引导安装或登录 CLI。源码自带调度脚本，不含模型、账号或订阅额度。

## 升级已有工作台

先停止运行中的任务，暂停定时任务，在旧终端按 `Ctrl+C`。备份项目目录和主目录中的 `.triad-studio`，Windows 上通常位于 `%USERPROFILE%\.triad-studio`。保留旧版程序，解压新版到新目录。不要复制旧版依赖或构建输出。

同一系统账号启动时沿用数据目录。v0.3.0 会读取旧设置并补充角色配置。检查「本地 CLI」「角色分工」「模型与权限」和项目路径。换电脑后需在新机分别登录 CLI，重新指定机器相关的路径。若要回退，停止新服务，先保存新增数据，再恢复对应版本的备份。

## 下载和校验

在 [v0.3.0 发布页](https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0) 下载 `triad-studio.zip` 和 `triad-studio.zip.sha256` 到同一目录。校验文件对应同名附件，GitHub 自动生成的 Source code 压缩包有不同的校验值。

macOS 在下载目录运行以下命令，显示 OK 后解压。

```sh
shasum -a 256 -c triad-studio.zip.sha256
```

Windows 在下载目录打开 PowerShell，运行以下命令。校验成功后解压。

```powershell
$expected = ((Get-Content .\triad-studio.zip.sha256 -Raw) -split '\s+')[0]
if ((Get-FileHash .\triad-studio.zip -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
Write-Output 'OK'
```

## 在本机启动

在包含 `package.json` 的目录打开终端，确认 `node -v` 至少为 24，`npm -v` 能显示版本。

```sh
npm run studio
```

Windows 也可双击 `start.bat`，macOS 可运行 `sh start.sh`。首次启动自动安装依赖，之后每次启动会重新构建。若 PowerShell 限制了脚本，可用 `npm.cmd run studio`。保留终端，看到服务启动提示后打开 [本机工作台](http://127.0.0.1:4325/)。[健康检查](http://127.0.0.1:4325/api/health) 应返回 `service` 为 `triad-studio`。

如需分步安装或排查问题，可以依次执行以下命令。已完成构建且未修改源码时，下次可直接运行 `npm start`。

```sh
npm ci
npm run doctor
npm run build
npm start
```

## 连接第一个 CLI

1. 使用你信任的发行渠道安装 CLI。在终端按该工具的指引登录，例如 `codex login` 或 `agy login`。已有可用登录状态时无需重新登录。
2. 在「连接本地 CLI」或「设置 → 本地 CLI」点「重新扫描」。确认可执行文件和账号状态后，点 **Link**。工具未列出时展开「未安装」，填写可信可执行文件的绝对路径。
3. 在「角色分工」确认分配。只连接一个工具时，它兼任统筹和执行，顾问关闭。要恢复经典组合，可连接 Antigravity Gemini、Claude AGY 和 Codex。
4. 在「模型与权限」检查可用模型和目录权限。先用空目录试一次只读任务，再接入真实项目。详见[使用指南](usage.md)和[权限与数据](privacy.md)。

Windows 上的 Antigravity 自动模式要求系统版本达到 Windows 11 24H2 对应的构建号。旧系统上保留规划模式，写入时不强制开启自动批准。具体 CLI 的平台支持以本机版本为准。

## 让 Agent 帮你安装

将下面的内容发给可以操作本机终端的助手。

```text
请按 Triad Studio v0.3.0 安装指南检查 Node.js、npm 和已有 CLI。优先使用我提供的源码，
或从 https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0 下载并校验同名 ZIP。
保留旧目录和用户数据，解压到新目录。登录由我本人完成，不读取或索取凭据。
运行 npm run studio，检查首页与 /api/health。不要发送测试任务。告诉我本机地址和停止方法。
```
