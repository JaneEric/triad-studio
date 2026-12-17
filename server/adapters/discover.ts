import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readCliConfig } from "../configStore.js";
import { expandHome, killProcessTree } from "../platform.js";
import { CLI_REGISTRY, getManifest } from "./registry.js";
import type { CliManifest, CliPreference, CliStatus } from "./types.js";

export { readCliConfig, saveCliConfig } from "../configStore.js";

interface SearchOptions {
  home?: string;
  /** An explicit search path isolates discovery from system paths and environment overrides. */
  searchPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function candidates(cli: CliManifest, pref: CliPreference, options: SearchOptions): string[] {
  const home = options.home ?? os.homedir();
  const system = options.searchPath === undefined;
  const paths = (options.searchPath ?? process.env.PATH ?? "").split(path.delimiter)
    .map(dir => dir.replace(/^"(.*)"$/, "$1")).filter(dir => path.isAbsolute(dir));
  if (system && process.platform === "win32" && process.env.APPDATA) {
    paths.push(path.join(process.env.APPDATA, "npm"));
  }
  const known = cli.knownPaths.filter(file => system || file.startsWith("~/"));
  if (system && cli.id === "codex") {
    known.push(path.join(path.dirname(process.execPath), "codex"));
    for (const bin of [process.env.TRI_REAL_CODEX_BIN, process.env.CODEX_BIN]) {
      if (bin && !bin.endsWith("codex-exec-shim.mjs")) known.push(bin);
    }
  }
  if (system && cli.bins[0] === "agy" && process.env.AGY_BIN) known.unshift(process.env.AGY_BIN);
  const selected = pref.customPath || (system && (cli.id === "codex" ? process.env.CODEX_BIN : cli.bins[0] === "agy" ? process.env.AGY_BIN : undefined));
  const files = selected ? [selected] : [...known, ...cli.bins.flatMap(bin => paths.map(dir => path.join(dir, bin)))];
  const seen = new Set<string>();
  const found: string[] = [];
  for (const file of files) {
    const expanded = expandHome(file, home);
    if (!path.isAbsolute(expanded)) continue;
    const suffixes = process.platform === "win32" && !path.extname(expanded) ? [".exe", ".cmd"] : [""];
    for (const suffix of suffixes) {
      const bin = expanded + suffix;
      try {
        const real = fs.realpathSync(bin);
        // The IDE also installs a 'trae' launcher. Never start it during discovery.
        if (seen.has(real) || (cli.id === "trae" && /[\\/]resources[\\/]app[\\/]bin[\\/]trae/i.test(real))) continue;
        fs.accessSync(real, fs.constants.X_OK);
        if (!fs.statSync(real).isFile()) continue;
        seen.add(real);
        found.push(bin);
        if (cli.id !== "codex") return found;
      } catch { /* broken link or missing installation */ }
    }
  }
  return found;
}

// Run npm's Windows shims through Node. Never pass prompts through cmd.exe or a shell.
export function cliCommand(bin: string, args: string[]): [string, string[]] {
  if (process.platform !== "win32" || !/\.cmd$/i.test(bin)) return [bin, args];
  const script = fs.readFileSync(bin, "utf8").match(/"(?:%dp0%|%~dp0)[\\/]?([^"\r\n]+?\.[cm]?js)"/i)?.[1];
  if (!script) throw new Error("Unsupported CLI shim: " + bin);
  return [process.execPath, [path.resolve(path.dirname(bin), script), ...args]];
}

interface Probe {
  ok: boolean;
  output: string;
  timeout: boolean;
}

// Match prompts even when the terminal emits colors or splits a word between writes.
export function authPromptDetector() {
  const tails = { stdout: "", stderr: "" };
  return (stream: keyof typeof tails, chunk: string) => {
    const window = tails[stream] + chunk;
    tails[stream] = window.slice(-256);
    return /authentication\s+required|waiting\s+for\s+authentication/i.test(stripVTControlCharacters(window));
  };
}

function probe(bin: string, args: string[], signal: AbortSignal): Promise<Probe> {
  return new Promise(resolve => {
    try {
      if (signal.aborted) return resolve({ ok: false, output: "", timeout: true });
      const [file, argv] = cliCommand(bin, args);
      const child = execFile(file, argv, { windowsHide: true, maxBuffer: 128 * 1024 },
        (err, stdout, stderr) => {
          signal.removeEventListener("abort", stop);
          resolve({ ok: !err, output: [stdout, stderr].join("\n").trim(), timeout: signal.aborted });
        });
      // Abort the whole wrapper tree, even when a child still holds a pipe open.
      function stop() {
        signal.removeEventListener("abort", stop);
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          void killProcessTree(child.pid).catch(() => child.kill("SIGKILL"));
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve({ ok: false, output: "", timeout: signal.aborted });
      }
      signal.addEventListener("abort", stop, { once: true });
      child.stdin?.end();
      const prompted = authPromptDetector();
      for (const stream of ["stdout", "stderr"] as const) {
        child[stream]?.on("data", chunk => {
          if (prompted(stream, chunk.toString())) stop();
        });
      }
    } catch { resolve({ ok: false, output: "", timeout: signal.aborted }); }
  });
}

function versionParts(output: string): number[] {
  const match = output.match(/(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?/);
  return match ? [+match[1], +match[2], +match[3], match[4] ? 0 : 1] : [-1];
}

function newer(a: string, b: string): boolean {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] > right[i];
  }
  return false;
}

function deadline(options: SearchOptions): AbortSignal {
  const timer = AbortSignal.timeout(options.timeoutMs ?? 3000);
  return options.signal ? AbortSignal.any([timer, options.signal]) : timer;
}

async function selectBinary(bins: string[], options: SearchOptions, signal: AbortSignal, runProbe = probe) {
  if (!bins.length) return { path: null, version: null, timeout: false };
  // Leave time for status even if one of several Codex installations hangs.
  const limit = bins.length > 1 ? AbortSignal.any([signal, AbortSignal.timeout(Math.floor((options.timeoutMs ?? 3000) * 0.8))]) : signal;
  const probes = await Promise.all(bins.map(bin => runProbe(bin, ["--version"], limit)));
  let best = -1;
  for (const [i, result] of probes.entries()) {
    if (result.ok && (best < 0 || newer(result.output, probes[best].output))) best = i;
  }
  return {
    path: bins[Math.max(0, best)],
    version: best < 0 ? null : stripVTControlCharacters(probes[best].output).split(/\r?\n/)[0].slice(0, 128) || null,
    timeout: best < 0 && probes.some(result => result.timeout)
  };
}

export async function resolveCli(id: string, options: SearchOptions = {}) {
  const bins = candidates(getManifest(id), readCliConfig(options.home).clis[id] ?? {}, options);
  return selectBinary(bins, options, deadline(options));
}

// Hot path for prompts: only Codex needs an election, and only with multiple candidates.
export async function resolveCliPath(id: string, options: SearchOptions = {}): Promise<string | null> {
  const cli = getManifest(id);
  const pref = readCliConfig(options.home).clis[id] ?? {};
  const bins = candidates(cli, pref, options);
  if (bins.length < 2) return bins[0] ?? null;
  return (await selectBinary(bins, options, deadline(options))).path;
}

export async function discoverClis(options: SearchOptions & { only?: string } = {}): Promise<CliStatus[]> {
  const home = options.home ?? os.homedir();
  const config = readCliConfig(home);
  // Both Antigravity manifests normally point at the same installation. Cache only
  // within this scan, so a subsequent login or path change is visible immediately.
  const probes = new Map<string, Promise<Probe>>();
  function probeOnce(bin: string, args: string[], signal: AbortSignal) {
    const key = JSON.stringify([bin, ...args]);
    const cached = probes.get(key);
    if (cached) return cached;
    const pending = probe(bin, args, signal);
    probes.set(key, pending);
    return pending;
  }
  const manifests = options.only ? [getManifest(options.only)] : CLI_REGISTRY;
  return Promise.all(manifests.map(async (cli): Promise<CliStatus> => {
    const { id, name, vendor, tier, capabilities, installHint, loginHint } = cli;
    const pref = config.clis[id] ?? {};
    const signal = deadline(options);
    const { path: bin, version, timeout } = await selectBinary(candidates(cli, pref, options), options, signal, probeOnce);
    const result = {
      id, name, vendor, tier, capabilities, installHint, loginHint, loginCommand: cli.loginCommand ?? loginHint, path: bin, version,
      linked: pref.linked === true, manualReady: pref.manualReady === true, customPath: pref.customPath
    };
    if (!bin) return { ...result, state: "not_installed" };
    if (pref.manualReady) return { ...result, state: "ready" };
    if (timeout || signal.aborted) return { ...result, state: "timeout" };
    let statusTimeout = false;
    const authenticated = await cli.detectAuth({
      home, signal,
      async status(args) {
        const check = await probeOnce(bin, args, signal);
        statusTimeout = check.timeout;
        return check.ok && !/not (?:logged|signed) in|unauthenticated|"loggedIn"\s*:\s*false/i.test(check.output);
      }
    });
    return { ...result, state: signal.aborted || statusTimeout ? "timeout" : authenticated ? "ready" : "needs_login" };
  }));
}
