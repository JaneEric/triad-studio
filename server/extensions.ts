import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { ExtensionEntry, ExtensionsSnapshot } from "./types.js";

type Source = ExtensionEntry["source"];
type Dictionary = Record<string, unknown>;
const dictionary = (value: unknown): value is Dictionary => !!value && typeof value === "object" && !Array.isArray(value);

// No descriptions, bodies, arguments, URLs or nested settings cross this boundary.
function identifier(value: string) {
  return /^[\p{L}\p{N}_.-]{1,100}$/u.test(value) && !/(?:^|[_.-])(?:env|headers?|token|key|api[_-]?key|authorization|password|secret|bearer|sk|ghp)(?:$|[_.-])/i.test(value)
    ? value : undefined;
}

function commandName(value: unknown) {
  if (typeof value !== "string" || /[\r\n]/.test(value)) return;
  const executable = value.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  if (!executable) return;
  const first = executable[1] || executable[2] || executable[3];
  if (/[$%=;&|<>]/.test(first) || first.includes("://")) return;
  return identifier(path.win32.basename(first));
}

function skillName(text: string) {
  const front = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
  const field = front?.match(/^name:[ \t]*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^#\r\n]+?))[ \t]*(?:#.*)?\r?$/m);
  return field && identifier(field[1] || field[2] || field[3]);
}

// Parse only direct tables and scalar command assignments. Any new table,
// including .env and .http_headers, ends the previous command scope.
function codexServers(text: string, add: (name: string, command?: string) => void) {
  let server: string | undefined;
  let multiline: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (multiline) {
      if (line.includes(multiline)) multiline = undefined;
      continue;
    }
    if (line.startsWith("#")) continue;
    const quote = /=[ \t]*("""|''')/.exec(line);
    if (quote && !line.slice(quote.index + quote[0].length).includes(quote[1])) {
      multiline = quote[1];
      continue;
    }
    if (line.startsWith("[")) {
      const table = /^\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*\]\s*(?:#.*)?$/.exec(line);
      server = table ? table[1] || table[2] || table[3] : undefined;
      if (server) add(server);
    } else if (server) {
      const command = /^command\s*=\s*(?:"([^"]+)"|'([^']+)')\s*(?:#.*)?$/.exec(line);
      if (command) add(server, command[1] || command[2]);
    }
  }
}

export async function scanExtensions(home = homedir()): Promise<ExtensionsSnapshot> {
  const skills = new Map<string, ExtensionEntry>();
  const mcp = new Map<string, ExtensionEntry>();

  // Check every component, including fixed directory names. Ignore symlinks,
  // devices, missing files and partially installed plugins.
  const directories = new Map<string, Promise<boolean>>();
  function directory(dir: string): Promise<boolean> {
    if (dir === home) return Promise.resolve(true);
    if (!directories.has(dir)) {
      directories.set(dir, directory(path.dirname(dir)).then(async parent =>
        parent && (await lstat(dir)).isDirectory()).catch(() => false));
    }
    return directories.get(dir)!;
  }
  async function children(dir: string) {
    if (!await directory(dir)) return [];
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    return entries.filter(item => item.isDirectory() && item.name !== "node_modules" && item.name !== ".git")
      .map(item => path.join(dir, item.name));
  }
  async function contents(file: string) {
    try {
      if (!await directory(path.dirname(file))) return;
      const info = await lstat(file);
      if (info.isFile() && info.size <= 2 * 1024 * 1024) return await readFile(file, "utf8");
    } catch { /* inaccessible installation */ }
  }
  function server(source: Source, name: string, command?: unknown) {
    if (!identifier(name)) return;
    const key = source + "/" + name;
    const bin = commandName(command);
    if (bin || !mcp.has(key)) mcp.set(key, { source, name, ...(bin && { command: bin }) });
  }
  async function config(source: Source, file: string) {
    const text = await contents(file);
    if (!text) return;
    let json: unknown;
    try { json = JSON.parse(text); } catch { return; }
    if (!dictionary(json)) return;
    function readServers(value: unknown) {
      if (!dictionary(value)) return;
      for (const [name, item] of Object.entries(value)) {
        if (dictionary(item)) server(source, name, item.command);
      }
    }
    const servers = json.mcpServers ?? json.mcp_servers;
    if (servers) readServers(servers);
    else if ([".mcp.json", "mcp.json"].includes(path.basename(file))) {
      // Some plugins use the server map directly, without a mcpServers wrapper.
      for (const [name, item] of Object.entries(json)) {
        if (dictionary(item) && (typeof item.command === "string" || typeof item.url === "string")) {
          server(source, name, item.command);
        }
      }
    }
    if (path.basename(file) === ".claude.json" && dictionary(json.projects)) {
      for (const project of Object.values(json.projects)) if (dictionary(project)) readServers(project.mcpServers);
    }
  }
  async function readSkill(source: Source, dir: string) {
    const text = await contents(path.join(dir, "SKILL.md"));
    const name = text && skillName(text);
    if (name) skills.set(source + "/" + name, { source, name });
  }
  async function readSkills(source: Source, root: string) {
    for (const dir of await children(root)) {
      if (path.basename(dir) === ".system") await readSkills(source, dir);
      else await readSkill(source, dir);
    }
  }
  async function plugins(source: Source, root: string, depth: number) {
    for (const dir of await children(root)) {
      if (depth) { await plugins(source, dir, depth - 1); continue; }
      await readSkill(source, dir);
      await readSkills(source, path.join(dir, "skills"));
      for (const file of [".mcp.json", "mcp.json", "plugin.json", "gemini-extension.json", ".claude-plugin/plugin.json"]) {
        await config(source, path.join(dir, file));
      }
    }
  }

  home = path.resolve(home);
  for (const source of ["Gemini", "Claude", "Codex", "Agents"] as const) {
    const root = path.join(home, "." + source.toLowerCase());
    for (const dir of source === "Gemini" ? [root, path.join(root, "config")] : [root]) {
      await readSkills(source, path.join(dir, "skills"));
      if (source === "Agents") continue;
      await plugins(source, path.join(dir, "plugins"), 0);
      if (source === "Claude" || source === "Codex") await plugins(source, path.join(dir, "plugins/cache"), 2);
      for (const file of ["settings.json", ".mcp.json", "mcp.json", "mcp_config.json"]) {
        await config(source, path.join(dir, file));
      }
    }
  }
  await config("Claude", path.join(home, ".claude.json"));
  const toml = await contents(path.join(home, ".codex/config.toml"));
  if (toml) codexServers(toml, (name, command) => server("Codex", name, command));
  const sorted = (entries: Map<string, ExtensionEntry>) => [...entries.values()].sort((a, b) =>
    a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
  return { skills: sorted(skills), mcp: sorted(mcp) };
}
