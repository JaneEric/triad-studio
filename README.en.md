# Triad Studio

[简体中文](README.md) · [Download v0.2.0](https://github.com/JaneEric/triad-studio/releases/tag/v0.2.0) · [Changelog (中文)](CHANGELOG.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [MIT](LICENSE)

Talk to Gemini in one local workspace. It can answer directly, ask Claude for design or architecture advice, dispatch coding tasks to Codex, or ask for a review before implementation. In that last flow, Gemini also checks the execution report against your request.

## What's changed in v0.2.0

- **Priority now affects launch order.** Press `⌘K` to open a structured task, check its folder and choose high priority. It starts before pending standard tasks. Running jobs continue uninterrupted.
- **Ask Claude without a project.** Leave the working directory blank to use a separate folder. Troubleshooting becomes available after two failed Codex rounds in the current conversation.
- **Stop and resume reliably.** Stale instructions cannot restart a stopped task. If launch failed before a session existed, retry in the same conversation. Gemini skips review when the current run produced no report.
- **Find older work.** The history list now includes conversations beyond the most recent 120. This release also fixes split Unicode messages and ambiguous quota reset times.

[Compare the 0.1.0 source with v0.2.0](https://github.com/JaneEric/triad-studio/compare/dd4d66cdfc570628f90423f1b25468e5b54ef217...v0.2.0)

**Upgrading an existing installation?** Stop running tasks, then stop the server with Control + C. Back up your project folders and `~/.triad-studio/`. Download `triad-studio.zip` and its checksum from the [release page](https://github.com/JaneEric/triad-studio/releases/tag/v0.2.0). Run `shasum -a 256 -c triad-studio.zip.sha256` in the download folder. Extract the verified ZIP into a new folder and run the four installation commands below from there. Keep the old folder until you have checked your conversations and settings.

![Triad Studio website showing a simulated portfolio redesign](docs/images/overview.png)

## Run on macOS

### Ask an agent to set up Triad Studio

Copy the whole prompt into your preferred AI assistant. An agent with access to your Mac’s terminal can run the setup. A chat assistant can walk you through it. Triad Studio uses your existing CLI sign-ins, so you don’t need a separate account.

```text
Help me install and start Triad Studio on this Mac.
If you can't run commands on my Mac, guide me one step at a time and wait for my reply.

1. Use the source folder I provide, or download the project into a new folder without overwriting files.
   https://github.com/JaneEric/triad-studio
2. Read docs/install.md. Check for Node.js 24, npm, Antigravity CLI (agy) and Codex CLI (codex).
   Follow the official instructions for missing tools. Keep my settings and ask before using admin privileges.
3. Check for Gemini and Claude with agy models. Run codex login status.
   Reuse existing sign-ins. If needed, pause for me to complete agy login or codex login, then check again.
   Never read or ask for passwords, verification codes, keys or credential files. Skip model test requests.
4. In the project root, run npm ci, npm run doctor, npm run build and npm start in order.
   Keep the service local. If port 4325 is busy, use a free port, for example PORT=4335 npm start.
5. Check the home page and verify that /api/health identifies the service as triad-studio.
   Report the working URL, model checks and how to stop and restart. Explain any blockers and the next step.
```

### Manual installation

Install [Node.js 24](https://nodejs.org/en/download), [Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) and [Codex CLI](https://developers.openai.com/codex/cli/). Sign in with `agy login` and `codex login`. Check `agy models` for both Gemini and Claude, then run `codex login status`. Model availability and charges depend on your accounts.

From the source directory, run the following commands.

```sh
npm ci
npm run doctor
npm run build
npm start
```

Open [the workspace](http://127.0.0.1:4325/). Review language, models and permissions in Settings. Start a new chat and choose a trusted folder, or enter a project name to create a directory under `~/Documents/Triad Studio/` when you send your first message. Try asking for a portfolio layout review followed by a working HTML prototype. The UI supports English and three Chinese locales. Some model instructions and responses use Chinese.

Stop jobs before stopping the server with Control + C. Use `PORT=4335 npm start` if the default port is busy. Set `AGY_BIN` or `CODEX_BIN` to absolute executable paths if needed. Run `npm run site` for the independent Chinese site and interactive examples at [localhost](http://127.0.0.1:4390/).

## Trust boundaries

The server is for one trusted local user. Never expose it to a network. Codex can write to the workspace by default. Use read-only mode for inspection. Records, logs and attachments live under `~/.triad-studio/`. Context may be sent to providers. Browser dictation may use a remote service. See [security policy](SECURITY.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

Created by [Oliver Chen](https://github.com/JaneEric) and released under the [MIT license](LICENSE). Independent software. No accounts, model weights, service credits or provider endorsement are included.
