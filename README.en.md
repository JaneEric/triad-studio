# Triad Studio

[简体中文](README.md) · [Download v0.3.0](https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0) · [Changelog in Chinese](CHANGELOG.md) · [Compare with v0.2.0](https://github.com/JaneEric/triad-studio/compare/v0.2.0...v0.3.0)

**Run your AI command-line tools in one local workspace.** Start with a single CLI or assign coordination, review and execution to different tools. Follow the conversation, commands and results in one place.

![Triad Studio role settings with an example Gemini, Claude AGY and Codex team](docs/images/settings.png)

## Changes since v0.2.0

- **Windows startup** via `start.bat`, with a shared `npm run studio` command for Windows and macOS.
- **Flexible roles** replace the fixed lineup. Link tools in the first-run guide or in Settings. Drag them onto roles and choose when to request a review.
- **Quota handling** shows 5H and Total windows where available. A reviewer can skip, switch models or ask. An executor can hand off once per turn. Changes to the write policy require confirmation.
- **Conversation controls** group consecutive commands, show failures and let you override the executor, model, effort and review preference for one message.
- **Schedules** accept minute intervals or five-field local cron expressions. The server must stay running. Tasks default to read-only, offer manual catch-up and pause after three consecutive failures.
- **Workspace tools** include four starter prompts, a read-only Skills and MCP inventory and a local diagnostic preview. Press `⌘K` or `Ctrl+K` to open the command palette.

## Start locally

1. Install Node.js 24 or later and npm. Sign in to at least one supported CLI. The dispatch runtime is included.
2. Download [triad-studio.zip and its SHA-256 file](https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0). For upgrades, stop tasks and the old server first. Back up your projects and the `.triad-studio` folder in your home directory. Extract the archive to a new location.
3. Run the following command from the folder containing `package.json`, or double-click `start.bat` on Windows.

```sh
npm run studio
```

4. Open [the workspace](http://127.0.0.1:4325/), click **Link** for a CLI and review roles, model access and permissions. Use a disposable project for your first task. Stop active tasks before pressing `Ctrl+C` in the terminal.

![The new conversation screen with four starter prompts, shown with demo data](docs/images/new-chat.png)

Run `npm run doctor` after installing dependencies to inspect local CLI status. If discovery misses a tool, specify its absolute path in Settings, then rescan.

### Installation prompt for your agent

```text
Help me install or upgrade Triad Studio v0.3.0. Guide me step by step if you cannot run commands.
Use my source folder or fetch triad-studio.zip and its .sha256 file from
https://github.com/JaneEric/triad-studio/releases/tag/v0.3.0
Verify the checksum and extract into a fresh folder. Preserve existing projects and settings.
Check Node.js 24+, npm and available AI CLIs. Let me handle login. Do not read or request
credentials or send model prompts. Run npm run studio on loopback only. Verify the homepage
and /api/health service name triad-studio. Explain how to link a CLI and stop the server.
```

## Supported tools and limits

13 profiles cover 12 tools. Antigravity Gemini and Claude AGY share `agy`. The other options are Codex, Claude Code, Gemini CLI, Qwen Code, Kimi Code, WorkBuddy (`codebuddy`), GitHub Copilot CLI, Cursor Agent, OpenCode, Trae CLI and iFlow CLI. Availability, authentication, stream output, quota reporting and permissions depend on the installed version and account.

Studio listens on loopback and uses existing CLI sessions. Each CLI may send project data to its provider and incur charges. Ordinary execution can write to the project. Review permissions and diagnostic reports before sharing anything. Never expose the server to a network.

[Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
