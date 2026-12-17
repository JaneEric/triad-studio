import { execFile } from "node:child_process";
import { homedir, release } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export function expandHome(file: string, home = homedir()): string {
  if (file === "~") return home;
  if (file.startsWith("~/") || (process.platform === "win32" && file.startsWith("~\\"))) {
    return path.join(home, file.slice(2));
  }
  return file;
}

export function isPidAlive(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

export async function killProcessTree(pid: number, platform = process.platform, execute = run): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return;
  if (platform === "win32") {
    try {
      await execute("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 });
    } catch (error) {
      if (isPidAlive(pid)) throw error;
    }
    return;
  }

  async function signalTree(signal: "TERM" | "KILL") {
    // Jobs may also come from the external plugin, without a private process group.
    await execute("pkill", ["-" + signal, "-P", String(pid)], { timeout: 3000 }).catch(() => {});
    try { process.kill(pid, signal === "TERM" ? "SIGTERM" : "SIGKILL"); }
    catch (error) { if (isPidAlive(pid)) throw error; }
  }
  if (!isPidAlive(pid)) return;
  await signalTree("TERM");
  const deadline = Date.now() + 2500;
  while (isPidAlive(pid) && Date.now() < deadline) await delay(120);
  if (isPidAlive(pid)) await signalTree("KILL");
}

export async function chooseDirectory(platform = process.platform, execute = run): Promise<string | null> {
  const options = { timeout: 180000, windowsHide: true };
  let stdout: string;
  if (platform === "darwin") {
    ({ stdout } = await execute("/usr/bin/osascript", ["-e", [
      "try", "activate", "return POSIX path of (choose folder)", "on error number -128", 'return ""', "end try"
    ].join("\n")], options));
  } else if (platform === "win32") {
    ({ stdout } = await execute("powershell.exe", ["-NoProfile", "-STA", "-Command", [
      "$ErrorActionPreference = 'Stop'",
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
      "Add-Type -AssemblyName System.Windows.Forms",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      "try {",
      "  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {",
      "    [Console]::WriteLine($dialog.SelectedPath)",
      "  }",
      "} finally { $dialog.Dispose() }"
    ].join("\n")], options));
  } else {
    throw new Error("无法打开文件夹选择器，请粘贴完整路径。");
  }
  const chosen = stdout.replace(/[\r\n]+$/, "");
  const paths = platform === "win32" ? path.win32 : path.posix;
  return chosen ? paths.resolve(chosen) : null;
}

// Windows 11 24H2 starts at build 26100. Unknown builds keep CLI permission prompts.
export function supportsAgyAutoMode(platform: string = process.platform, osRelease = release()): boolean {
  if (platform !== "win32") return true;
  const build = /^10\.0\.(\d+)(?:\.|$)/.exec(osRelease);
  return !!build && Number(build[1]) >= 26100;
}
