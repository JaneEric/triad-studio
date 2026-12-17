import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));

function npm(...args) {
  const cli = process.env.npm_execpath;
  const result = cli
    ? spawnSync(process.execPath, [cli, ...args], { stdio: "inherit" })
    : spawnSync("npm", args, { stdio: "inherit", shell: process.platform === "win32" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Triad Studio requires Node.js 24 or later.");
if (!existsSync("node_modules/vite/package.json") || !existsSync("node_modules/typescript/package.json")) npm("ci");
// An extracted upgrade can still contain the previous build.
npm("run", "build");
await import("../dist-server/index.js");
