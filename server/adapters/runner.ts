import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { authPromptDetector, cliCommand, resolveCliPath } from "./discover.js";
import { killProcessTree } from "../platform.js";
import { getManifest } from "./registry.js";
import type { AdapterRunRequest, AdapterRunResult } from "./types.js";

type Stream = "stdout" | "stderr";
type RunError = NonNullable<AdapterRunResult["error"]>;

interface ProcessOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStart?: (pid: number) => void;
  onLine?: (line: string, stream: Stream) => void;
  /** Long-running Studio jobs stream directly to their existing log instead of buffering. */
  log?: (chunk: string) => void;
}

function failed(code: RunError["code"], message: string): AdapterRunResult {
  return { ok: false, exitCode: null, stdout: "", stderr: "", error: { code, message } };
}

// Studio's local job and consultation wrappers share the same supervision as direct CLI runs.
export function runLocal(bin: string, args: string[], options: ProcessOptions = {}): Promise<AdapterRunResult> {
  return new Promise(resolve => {
    const { signal } = options;
    if (signal?.aborted) return resolve(failed("CANCELLED", "已取消"));
    const grouped = process.platform !== "win32";
    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      const [file, argv] = cliCommand(bin, args);
      child = spawn(file, argv, {
        cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true, detached: grouped, shell: false
      });
    } catch (error) {
      return resolve(failed("SPAWN_ERROR", String(error)));
    }

    const output = { stdout: "", stderr: "" };
    const lines = { stdout: "", stderr: "" };
    const prompted = authPromptDetector();
    let settled = false;
    const cancel = () => stop("CANCELLED", "已取消");
    const timer = options.timeoutMs === undefined ? undefined :
      setTimeout(() => stop("TIMEOUT", "CLI 执行超时"), options.timeoutMs);

    function finish(exitCode: number | null, error?: RunError) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      resolve({ ...output, exitCode, ok: !error, ...(error && { error }) });
    }

    function stop(code: RunError["code"], message: string) {
      if (settled) return;
      // Target only the group created by this spawn. A wrapper may have a child
      // holding both pipes open even after the wrapper itself has exited.
      if (child.pid) {
        if (grouped) {
          try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
        } else {
          void killProcessTree(child.pid).catch(() => child.kill("SIGKILL"));
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      finish(null, { code, message });
    }

    function consume(stream: Stream, chunk: string) {
      if (settled) return;
      if (options.log) options.log(chunk);
      else output[stream] += chunk;
      // OAuth prompts often have no line break, and may span reads or ANSI escapes.
      if (prompted(stream, chunk)) {
        stop("AUTH_REQUIRED", "请先在终端完成 CLI 登录");
        return;
      }
      if (options.onLine) {
        const parts = (lines[stream] + chunk).split(/\r?\n/);
        lines[stream] = parts.pop()!;
        for (const line of parts) {
          if (settled) break;
          options.onLine(line, stream);
        }
      }
    }

    child.on("error", error => finish(null, { code: "SPAWN_ERROR", message: error.message }));
    for (const stream of ["stdout", "stderr"] as const) {
      child[stream].setEncoding("utf8").on("data", (chunk: string) => {
        try { consume(stream, chunk); }
        catch (error) { stop("EXIT_ERROR", String(error)); }
      });
    }
    child.on("close", code => {
      if (settled) return;
      try {
        for (const stream of ["stdout", "stderr"] as const) {
          if (lines[stream]) options.onLine?.(lines[stream], stream);
        }
      } catch (error) {
        return finish(code, { code: "EXIT_ERROR", message: String(error) });
      }
      finish(code, code === 0 ? undefined : { code: "EXIT_ERROR", message: output.stderr.trim() || `CLI 退出码 ${code}` });
    });
    signal?.addEventListener("abort", cancel, { once: true });
    try { if (child.pid) options.onStart?.(child.pid); }
    catch (error) { stop("SPAWN_ERROR", String(error)); }
  });
}

export async function runAdapter(request: AdapterRunRequest): Promise<AdapterRunResult> {
  if (request.signal?.aborted) return failed("CANCELLED", "已取消");
  const cli = getManifest(request.id);
  const timeoutMs = request.timeoutMs ?? 60_000;
  const start = Date.now();
  const bin = request.bin ?? await resolveCliPath(cli.id, {
    signal: request.signal, timeoutMs: Math.min(3000, timeoutMs)
  });
  if (request.signal?.aborted) return failed("CANCELLED", "已取消");
  if (!bin) return failed("NOT_INSTALLED", cli.installHint);
  const remaining = timeoutMs - (Date.now() - start);
  if (remaining <= 0) return failed("TIMEOUT", "CLI 执行超时");
  let plainOutput = !cli.capabilities.streamJson;
  return runLocal(bin, cli.buildArgs(request), {
    cwd: request.cwd, signal: request.signal, timeoutMs: remaining, onStart: request.onStart,
    env: { ...process.env, TRIAD_STUDIO_TURN: request.turnId },
    onLine: request.onEvent && ((line, stream) => {
      // A blank line in plain Markdown separates paragraphs or belongs to
      // a code block. A blank line in a JSONL stream is just whitespace.
      if (stream === "stdout" && (!cli.capabilities.streamJson || (plainOutput && !line.trim()))) {
        request.onEvent!({ type: "text", text: line, stream });
        return;
      }
      const event = cli.parseEvent(line, stream);
      if (stream === "stdout" && event) plainOutput = !event.raw;
      if (event) request.onEvent!(event);
    })
  });
}
