import { readFile } from "node:fs/promises";
import path from "node:path";
import { supportsAgyAutoMode } from "../platform.js";
import type { AdapterEvent, AdapterOptions, CliCapabilities, CliManifest } from "./types.js";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function content(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(part => content(record(part).text)).join("");
  return "";
}

// Antigravity uses a string discriminator and a nested object of the same name.
// Other CLIs (notably Claude Code) put an object in "event" instead.
function agyEvent(raw: Record<string, unknown>, stream: AdapterEvent["stream"]): AdapterEvent {
  const kind = String(raw.event);
  const payload = record(raw[kind]);
  const event = (type: AdapterEvent["type"], text: string) => ({ type, text, stream, raw });
  const failed = payload.status && !/^(success|ok|completed)$/i.test(String(payload.status));
  if (kind === "error" || (kind === "result" && (raw.error || payload.error || failed))) {
    const error = payload.error ?? raw.error;
    return event("error", content(record(error).message) || content(error) || content(payload.message)
      || content(raw.message) || content(payload.response) || content(payload.status) || "Antigravity CLI 执行失败");
  }
  if (kind === "result") return event("result", content(payload.response) || content(raw.result));
  if (kind === "step_update") {
    if (payload.step_type === "agent_response" && typeof payload.text_delta === "string") {
      return event("text", payload.text_delta);
    }
    if (payload.step_type === "tool_call" || payload.step_type === "tool_use") {
      return event("tool", content(payload.tool_name) || content(record(payload.tool_call).name));
    }
  }
  return event("status", kind);
}

// Only unwrap a complete, identifiable AGY stream in old Studio records.
// JSON examples, fenced code and ordinary Markdown must survive unchanged.
export function recoverAgyAnswer(text: string): string {
  if (!text.startsWith("{") || !text.includes('"conversation_id"') || !text.includes("\n")) return text;
  let deltas = "", final = "", failure = "";
  let conversationId: string | undefined;
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    let raw;
    try { raw = record(JSON.parse(line)); } catch { return text; }
    if (i === 0) {
      if (raw.event !== "init" || typeof raw.conversation_id !== "string" || !raw.init) return text;
      conversationId = raw.conversation_id;
    }
    if (typeof raw.event !== "string" || (i > 0 && raw.event === "init")) return text;
    const id = raw.conversation_id ?? record(raw[raw.event]).conversation_id;
    if (id && id !== conversationId) return text;
    const event = agyEvent(raw, "stdout");
    if (event.type === "text") deltas += event.text;
    if (event.type === "result" && event.text.trim()) final = event.text;
    if (event.type === "error") failure = event.text;
  }
  return (failure || final || deltas).trim() || text;
}

// Accept both plain print mode and the JSONL envelopes used by the official CLIs.
// Preserve metadata for consumers that need session IDs, tool arguments or usage.
function parseEvent(line: string, stream: "stdout" | "stderr" = "stdout", agy = false): AdapterEvent | null {
  if (!line.trim()) return null;
  const plain: AdapterEvent = { type: stream === "stderr" ? "error" : "text", text: line, stream };
  if (!line.trimStart().startsWith("{")) return plain;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(line); } catch { return plain; }
  if (agy && typeof raw.event === "string" && !raw.type && !raw.role && !raw.route) {
    return agyEvent(raw, stream);
  }
  const item = record(raw.item);
  const part = record(raw.part);
  const data = record(raw.data);
  const message = record(raw.message);
  const event = record(raw.event);
  const delta = record(event.delta ?? raw.delta);
  const kind = String(raw.type ?? raw.role ?? "");
  const pieces = message.content ?? raw.content;
  const tool = Array.isArray(pieces) && pieces.find(p => record(p).type === "tool_use");
  const text = content(delta.text) || content(item.text) || content(part.text) || content(data.content)
    || content(data.deltaContent) || content(pieces) || content(raw.text) || content(raw.delta) || content(raw.message);
  if (raw.is_error || raw.error || kind === "error" || kind === "turn.failed" ||
      (kind === "result" && raw.status === "error")) {
    return { type: "error", text: content(record(raw.error).message) || content(raw.error) ||
      content(raw.message) || content(raw.result) || text || content(record(raw.error).code) || "CLI 执行失败", stream, raw };
  }
  if (kind === "result" || kind === "turn.completed") {
    return { type: "result", text: content(raw.result) || text, stream, raw };
  }
  if (tool || kind.startsWith("tool") || /command_execution|file_change|tool_call/.test(String(item.type))) {
    return { type: "tool", text: content(record(tool).name) || content(item.command) ||
      content(part.tool) || content(raw.tool_name) || content(data.toolName) || text, stream, raw };
  }
  if (kind.startsWith("item.")) {
    if (kind === "item.completed" && item.type === "agent_message" && text) {
      return { type: "text", text, stream, raw, complete: true };
    }
    return { type: "status", text: kind, stream, raw };
  }
  if (/^(system|init|reasoning|thinking|status|usage|rate_limit_event)$/.test(kind) ||
      /^(user\.|system\.|assistant\.reasoning)/.test(kind) ||
      raw.role === "system" || message.role === "user" || message.role === "system") {
    return { type: "status", text: kind, stream, raw };
  }
  if (text && (kind === "assistant.message" || (kind === "assistant" && message.type === "message"))) {
    return { type: "text", text, stream, raw, complete: true };
  }
  if (kind && raw.role !== "user" && kind !== "user" && text) return { type: "text", text, stream, raw };
  return kind ? { type: "status", text: kind, stream, raw } : plain;
}

// The only CLI probes invoked by detectAuth are non-interactive status commands.
const statusCheck = (...args: string[]): CliManifest["detectAuth"] => ({ status }) => status(args);
const credentials = (...files: string[]): CliManifest["detectAuth"] => async ({ home, signal }) => {
  for (const file of files) {
    try {
      const value = record(JSON.parse(await readFile(path.join(home, file), { encoding: "utf8", signal })));
      // Inspect the shape only. Never return, copy or persist any credential.
      const entries = [value, ...Object.values(value).map(record)];
      if (entries.some(entry => ["access_token", "refresh_token", "accessToken", "refreshToken",
        "oauth_token", "token", "access", "refresh"].some(key => typeof entry[key] === "string" && entry[key]))) return true;
    } catch { /* absent, unreadable or incomplete credentials */ }
  }
  return false;
};

const standard: CliCapabilities = {
  roles: ["coordinator", "reviewer", "executor"], readOnly: true, write: true, streamJson: true, effort: false
};
const model = (r: AdapterOptions) => r.model ? ["--model", r.model] : [];
const effort = (r: AdapterOptions) => r.effort ? ["--effort", r.effort] : [];
const stream = (r: AdapterOptions) => r.plainText ? [] : ["--output-format", "stream-json"];
const bypass = (r: AdapterOptions) => r.write && r.autoApprove ? ["--dangerously-skip-permissions"] : [];
const sandbox = (r: AdapterOptions) => ["--sandbox", r.write ? "workspace-write" : "read-only"];

export function agyModel(claude: boolean, r: Pick<AdapterOptions, "model" | "effort">) {
  const base = r.model || (claude ? "claude-opus-5-5" : "gemini-4-neon");
  const level = !claude && base === "gemini-4-carbon" && ["xhigh", "max"].includes(r.effort ?? "")
    ? "high" : !claude && r.effort === "max" ? "xhigh" : r.effort;
  return level && !/-(low|medium|high|xhigh|max)$/.test(base) ? `${base}-${level}` : base;
}

function antigravity(claude: boolean): CliManifest {
  return {
    id: claude ? "agy-claude" : "agy-gemini",
    name: claude ? "Claude AGY" : "Antigravity Gemini",
    vendor: "Google", tier: 1, bins: ["agy"],
    knownPaths: ["~/.local/bin/agy", "~/AppData/Local/agy/bin/agy.exe"],
    installHint: "安装 Google Antigravity CLI", loginHint: "agy login",
    capabilities: { ...standard, effort: true },
    detectAuth: statusCheck("login", "--status"),
    buildArgs(r, platform = process.platform) {
      const slug = agyModel(claude, r);
      const mode = !r.write ? ["--mode", "plan"] :
        supportsAgyAutoMode(platform) ? ["--mode", "auto", ...bypass(r)] : [];
      return ["--model", slug, ...effort(r), ...mode,
        ...(r.disableSlashCommands ? ["--disable-slash-commands"] : []), ...stream(r), "-p", r.prompt];
    },
    parseEvent: (line, stream) => parseEvent(line, stream, true)
  };
}

function claudeArgs(r: AdapterOptions): string[] {
  return [...model(r), "--permission-mode", r.write ? "acceptEdits" : "plan", ...bypass(r),
    ...stream(r), ...(r.plainText ? [] : ["--verbose"]), "-p", r.prompt];
}

export const CLI_REGISTRY: readonly CliManifest[] = [
  antigravity(false),
  antigravity(true),
  {
    id: "codex", name: "OpenAI Codex CLI", vendor: "OpenAI", tier: 1, bins: ["codex"],
    knownPaths: [
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      "/Applications/Codex.app/Contents/Resources/codex",
      "~/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      "~/Applications/Codex.app/Contents/Resources/codex",
      "~/.local/bin/codex", "/opt/homebrew/bin/codex", "/usr/local/bin/codex"
    ],
    installHint: "安装 Codex 桌面端或 npm install -g @openai/codex", loginHint: "codex login",
    capabilities: { ...standard, effort: true },
    detectAuth: statusCheck("login", "status"),
    buildArgs(r, platform = process.platform) {
      const paths = platform === "win32" ? path.win32 : path.posix;
      return ["exec", "--skip-git-repo-check", ...(r.plainText ? [] : ["--json"]), ...model(r),
        ...(r.effort ? ["-c", "model_reasoning_effort=" + JSON.stringify(r.effort)] : []),
        ...(r.cwd && paths.isAbsolute(r.cwd) ? ["--cd", paths.normalize(r.cwd)] : []),
        ...sandbox(r), ...(r.write && r.autoApprove ? ["-c", 'approval_policy="never"'] : []), "--", r.prompt];
    },
    parseEvent
  },
  {
    id: "claude-code", name: "Claude Code", vendor: "Anthropic", tier: 1, bins: ["claude"],
    knownPaths: ["~/.local/bin/claude", "/opt/homebrew/bin/claude"],
    installHint: "安装 Anthropic Claude Code", loginHint: "claude auth login",
    capabilities: { ...standard, effort: true }, detectAuth: statusCheck("auth", "status", "--json"),
    buildArgs: r => [...effort(r), ...claudeArgs(r)], parseEvent
  },
  {
    id: "gemini-cli", name: "Gemini CLI", vendor: "Google", tier: 1, bins: ["gemini"],
    knownPaths: ["~/.local/bin/gemini", "/opt/homebrew/bin/gemini"],
    installHint: "npm install -g @google/gemini-cli", loginHint: "gemini",
    capabilities: standard, detectAuth: credentials(".gemini/oauth_creds.json"),
    buildArgs: r => [...model(r), "--approval-mode", r.write ? "auto_edit" : "plan", ...stream(r), "-p", r.prompt],
    parseEvent
  },
  {
    id: "qwen", name: "Qwen Code", vendor: "Alibaba", tier: 2, bins: ["qwen"],
    knownPaths: ["~/.local/bin/qwen"], installHint: "npm install -g @qwen-code/qwen-code", loginCommand: "qwen", loginHint: "在 qwen 中执行 /auth",
    capabilities: standard, detectAuth: credentials(".qwen/oauth_creds.json"),
    buildArgs: r => [...model(r), "--approval-mode", r.write ? "auto-edit" : "plan", ...stream(r), "-p", r.prompt],
    parseEvent
  },
  {
    id: "kimi", name: "Kimi Code", vendor: "Moonshot AI", tier: 2, bins: ["kimi"],
    knownPaths: ["~/.local/bin/kimi"], installHint: "安装 Kimi Code CLI", loginCommand: "kimi", loginHint: "在 kimi 中执行 /login",
    capabilities: standard, detectAuth: credentials(".kimi/credentials/kimi-code.json", ".kimi/credentials.json"),
    buildArgs: r => ["--print", ...model(r), ...stream(r), ...(r.write ? [] : ["--plan"]), "-p", r.prompt],
    parseEvent
  },
  {
    id: "codebuddy", name: "WorkBuddy", vendor: "Tencent", tier: 2, bins: ["codebuddy"],
    knownPaths: ["~/.local/bin/codebuddy", "~/.codebuddy/bin/codebuddy"],
    installHint: "安装腾讯 WorkBuddy CLI", loginCommand: "codebuddy", loginHint: "在 codebuddy 中执行 /login",
    capabilities: standard, detectAuth: credentials(".codebuddy/.credentials.json", ".codebuddy/auth.json"),
    buildArgs: claudeArgs, parseEvent
  },
  {
    id: "copilot", name: "GitHub Copilot CLI", vendor: "GitHub", tier: 2, bins: ["copilot"],
    knownPaths: ["~/.local/bin/copilot", "/opt/homebrew/bin/copilot"],
    installHint: "npm install -g @github/copilot", loginHint: "copilot login",
    capabilities: standard, detectAuth: credentials(".copilot/hosts.json", ".config/github-copilot/hosts.json"),
    buildArgs: r => [...model(r), ...(r.plainText ? [] : ["--output-format", "json"]),
      ...(r.write ? ["--allow-tool=write"] : ["--plan", "--deny-tool=write,shell"]), "-p", r.prompt],
    parseEvent
  },
  {
    id: "cursor-agent", name: "Cursor Agent", vendor: "Cursor", tier: 2, bins: ["cursor-agent", "agent"],
    knownPaths: ["~/.local/bin/cursor-agent", "~/.local/bin/agent"],
    installHint: "安装 Cursor CLI", loginHint: "cursor-agent login",
    capabilities: standard, detectAuth: statusCheck("status"),
    buildArgs: r => [...model(r), ...stream(r), ...(r.write ? ["--force"] : ["--mode", "ask"]), "--print", "--", r.prompt],
    parseEvent
  },
  {
    id: "opencode", name: "OpenCode", vendor: "Anomaly", tier: 2, bins: ["opencode"],
    knownPaths: ["~/.opencode/bin/opencode", "~/.local/bin/opencode"],
    installHint: "安装 OpenCode CLI", loginHint: "opencode auth login",
    capabilities: standard, detectAuth: credentials(".local/share/opencode/auth.json"),
    buildArgs: r => ["run", "--format", "json", "--agent", r.write ? "build" : "plan", ...model(r), "--", r.prompt],
    parseEvent
  },
  {
    id: "trae", name: "Trae CLI", vendor: "ByteDance", tier: 2, bins: ["traecli", "trae"],
    knownPaths: ["~/.trae/bin/traecli", "~/.local/bin/traecli", "~/.local/bin/trae"],
    installHint: "安装 TRAE CLI 2.0", loginHint: "traecli login",
    capabilities: standard, detectAuth: statusCheck("login", "status"),
    buildArgs: r => ["exec", ...(r.plainText ? [] : ["--json"]), ...sandbox(r), ...model(r), "--", r.prompt],
    parseEvent
  },
  {
    id: "iflow", name: "iFlow CLI", vendor: "iFlow", tier: 2, bins: ["iflow"],
    knownPaths: ["~/.local/bin/iflow"], installHint: "npm install -g @iflow-ai/iflow-cli", loginCommand: "iflow", loginHint: "在 iflow 中执行 /auth",
    capabilities: { ...standard, streamJson: false }, detectAuth: credentials(".iflow/oauth_creds.json"),
    buildArgs: r => [...model(r), "--approval-mode", r.write ? "autoEdit" : "plan", "-p", r.prompt],
    parseEvent
  }
];

export function getManifest(id: string): CliManifest {
  const manifest = CLI_REGISTRY.find(cli => cli.id === id);
  if (!manifest) throw new Error(`Unknown CLI: ${id}`);
  return manifest;
}
