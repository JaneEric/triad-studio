import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chooseDirectory, killProcessTree, supportsAgyAutoMode } from "../dist-server/platform.js";
import { CLI_REGISTRY, getManifest } from "../dist-server/adapters/registry.js";
import { readCliConfig, saveCliConfig } from "../dist-server/adapters/discover.js";
import { workspace } from "./workspace.mjs";

test("Windows taskkill targets only a valid job tree and hides its console", async () => {
  const calls = [];
  const execute = async (...args) => calls.push(args);
  for (const pid of [-2, 0, 1, 1.5, process.pid, NaN]) await killProcessTree(pid, "win32", execute);
  const job = process.pid + 1;
  await killProcessTree(job, "win32", execute);
  assert.equal(calls.length, 1);
  const [file, args, options] = calls[0];
  assert.equal(file, "taskkill.exe");
  assert.deepEqual(args, ["/PID", String(job), "/T", "/F"]);
  assert.equal(options.windowsHide, true);
});

test("native folder dialogs preserve Unicode paths and cancellation, with manual fallback", async () => {
  const path = await chooseDirectory("win32", async (file, args, options) => {
    assert.equal(file, "powershell.exe");
    assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-STA", "-Command"]);
    assert.match(args[3], /System\.Windows\.Forms\.FolderBrowserDialog/);
    assert.match(args[3], /UTF8Encoding/);
    assert.match(args[3], /DialogResult\]::OK/);
    assert.equal(options.windowsHide, true);
    return { stdout: "C:\\Work Space\\项目\r\n" };
  });
  assert.equal(path, "C:\\Work Space\\项目");
  assert.equal(await chooseDirectory("win32", async () => ({ stdout: "" })), null);
  assert.equal(await chooseDirectory("darwin", async (file, args) => {
    assert.equal(file, "/usr/bin/osascript");
    assert.match(args[1], /choose folder/);
    return { stdout: "/tmp/项目/\n" };
  }), "/tmp/项目");
  await assert.rejects(chooseDirectory("linux"), /粘贴完整路径/);
});

test("agy keeps plan mode and gates automatic approval on Windows 11 24H2", () => {
  for (const release of ["10.0.19045", "10.0.22631", "unknown"]) assert.equal(supportsAgyAutoMode("win32", release), false);
  assert.equal(supportsAgyAutoMode("win32", "10.0.26100"), true);
  assert.equal(supportsAgyAutoMode("win32", "10.0.26200.100"), true);
  for (const id of ["agy-gemini", "agy-claude"]) {
    const { buildArgs } = getManifest(id);
    const request = { prompt: "检查目录", autoApprove: true };
    const read = buildArgs(request, "win32");
    assert.ok(read.includes("plan") && !read.includes("--dangerously-skip-permissions"));
    const write = buildArgs({ ...request, write: true }, "win32");
    assert.equal(write.includes("auto"), supportsAgyAutoMode("win32"));
    assert.equal(write.includes("--dangerously-skip-permissions"), supportsAgyAutoMode("win32"));
    assert.equal(write.at(-1), request.prompt);
    assert.ok(buildArgs({ ...request, write: true }, "darwin").includes("auto"));
  }
});

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "studio-clis-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  // Mask desktop installations as well as PATH so no real CLI or credentials are used.
  const clis = Object.fromEntries(CLI_REGISTRY.filter(cli => cli.id !== "codebuddy")
    .map(cli => [cli.id, { customPath: join(bin, "missing-" + cli.id) }]));
  saveCliConfig({ clis }, home);
  const cli = (name, version) => {
    const file = join(bin, name);
    const code = 'console.log(' + JSON.stringify(version) + ');';
    if (process.platform === "win32") {
      writeFileSync(file + ".mjs", code);
      writeFileSync(file + ".cmd", '@node "%~dp0' + name + '.mjs" %*');
      return file + ".cmd";
    }
    writeFileSync(file, "#!/bin/sh\necho '" + version + "'\n", { mode: 0o700 });
    return file;
  };
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise(done => listener.close(done));
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, PATH: bin, PORT: String(port) };
  const child = spawn(process.execPath, ["dist-server/index.js"], {
    env, windowsHide: true, stdio: ["ignore", "pipe", "inherit"]
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
    rmSync(home, { recursive: true, force: true });
  });
  await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const base = "http://127.0.0.1:" + port;
  const api = async (suffix = "", method = "GET", body, status = 200) => {
    const response = await fetch(base + "/api/clis" + suffix, {
      method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" }
    });
    assert.equal(response.status, status, method + " " + suffix);
    return response.json();
  };
  return { home, cli, base, api };
}

const buddy = data => data.clis.find(cli => cli.id === "codebuddy");
test("CLI API caches discovery, refreshes on demand and persists validated partial updates", async t => {
  const { api, cli, home } = await fixture(t);
  const first = await api();
  assert.equal(first.clis.length, 13);
  assert.equal(first.onboardingCompleted, false);
  assert.ok(Number.isFinite(Date.parse(first.scannedAt)));
  assert.equal(buddy(first).name, "WorkBuddy");
  assert.equal(buddy(first).state, "not_installed");
  cli("codebuddy", "1.2.3");
  assert.deepEqual(await api(), first);
  const fresh = await api("?fresh=1");
  assert.equal(buddy(fresh).version, "1.2.3");
  assert.equal(buddy(fresh).state, "needs_login");
  cli("codebuddy", "1.2.4");
  const scan = await api("/scan", "POST");
  assert.equal(buddy(scan).version, "1.2.4");
  assert.deepEqual(await api(), scan);
  const customPath = cli("自定义 buddy", "2.0.0");
  const linked = await api("/codebuddy/link", "PUT", { linked: true, customPath, manualReady: true });
  assert.deepEqual(linked.cli, buddy(linked));
  assert.equal(linked.clis.length, 13);
  assert.equal(linked.cli.state, "ready");
  assert.equal(linked.cli.version, "2.0.0");
  assert.equal(linked.cli.path, customPath);
  assert.equal(linked.cli.linked, true);
  assert.deepEqual(buddy(await api()), linked.cli);
  assert.equal((await api("/onboarding", "POST", { completed: true })).onboardingCompleted, true);
  assert.equal((await api()).onboardingCompleted, true);

  await api("/invalid/link", "PUT", { linked: true }, 404);
  for (const body of [null, {}, { linked: "yes" }, { customPath: 7 }, { customPath: "./unsafe" },
    { manualReady: 1 }, { linked: false, token: "discard" }]) await api("/codebuddy/link", "PUT", body, 400);
  await api("/onboarding", "POST", { completed: 0 }, 400);
  const stored = JSON.parse(readFileSync(join(home, ".triad-studio", "clis.json"), "utf8"));
  assert.deepEqual(stored.clis.codebuddy, { linked: true, customPath, manualReady: true });
  assert.equal(stored.onboardingCompleted, true);

  await Promise.all([api("/codebuddy/link", "PUT", { linked: false }), api("/qwen/link", "PUT", { linked: true })]);
  const updated = await api();
  assert.equal(buddy(updated).linked, false);
  assert.equal(buddy(updated).customPath, customPath);
  assert.equal(updated.clis.find(cli => cli.id === "qwen").linked, true);
  const cleared = await api("/codebuddy/link", "PUT", { customPath: "" });
  assert.equal(cleared.cli.customPath, undefined);
  assert.equal(cleared.cli.manualReady, false);
  assert.equal(cleared.cli.state, "needs_login");
  await api("/onboarding", "POST", { completed: false });
  assert.equal(readCliConfig(home).onboardingCompleted, false);
});

const button = (root, name) => root.getByRole("button", { name, exact: true });

test("Playwright settings link WorkBuddy and retain its custom path after reloading", async t => {
  const { home, cli, base } = await fixture(t);
  const customPath = cli("Work Buddy", "3.4.5");
  const studio = await workspace();
  t.after(studio.close);
  const { page } = studio;
  page.setDefaultTimeout(6000);
  await page.route(/\/api\/clis\b/, async route => {
    const { pathname, search } = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ headers: { ...route.request().headers(), origin: new URL(base).origin }, url: base + pathname + search }) });
  });
  const settings = page.getByRole("dialog", { name: "设置" });
  const row = settings.locator('[data-cli-id="codebuddy"]');
  const open = async () => {
    await studio.load();
    assert.equal(await page.locator(".sp-cli-onboarding[open]").count(), 0);
    await button(page, "设置").click();
    await settings.getByRole("tab", { name: "本地 CLI" }).click();
    await row.getByText("WorkBuddy", { exact: true }).waitFor();
    assert.equal(await settings.locator("[data-cli-id]").count(), 13);
  };
  await open();
  await button(settings, "重新扫描").click();
  await button(row, "配置路径").click();
  await row.getByRole("textbox").fill(customPath);
  await button(row, "保存路径").click();
  await row.getByText("3.4.5").waitFor();
  await button(row, "复制登录命令").click();
  await button(row, "已复制").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "codebuddy");
  await button(row, "Link").click();
  await button(row, "取消 Link").waitFor();
  assert.equal(readCliConfig(home).clis.codebuddy.linked, true);
  assert.equal(readCliConfig(home).clis.codebuddy.customPath, customPath);
  await open();
  await button(row, "取消 Link").waitFor();
  await button(row, "配置 WorkBuddy 的路径").click();
  assert.equal(await row.getByRole("textbox").inputValue(), customPath);
  await button(row, "取消 Link").click();
  await button(row, "Link").waitFor();
  assert.equal(readCliConfig(home).clis.codebuddy.linked, false);
  await button(settings, "本地 CLI 引导").click();
  const modal = page.getByRole("dialog", { name: "连接本地 CLI" });
  await modal.waitFor();
  const completed = page.waitForResponse("**/api/clis/onboarding");
  await button(modal, "暂时跳过").click();
  await completed;
  assert.equal(readCliConfig(home).onboardingCompleted, true);
  assert.deepEqual(studio.errors, []);
});

test("Playwright onboarding requires a valid first run and remains available through Ctrl+K", async t => {
  const studio = await workspace();
  t.after(studio.close);
  const { page, snapshot } = studio;
  page.setDefaultTimeout(6000);
  await studio.load();
  snapshot.ledger = [];
  snapshot.activeRuns = [];
  const modal = page.getByRole("dialog", { name: "连接本地 CLI" });
  const reloadEmpty = async () => {
    const result = page.waitForResponse("**/api/clis");
    await page.reload();
    await (await result).finished();
    await page.waitForLoadState("networkidle");
  };

  // The original workspace mock returns {ok:true} for endpoints it doesn't know.
  await reloadEmpty();
  assert.equal(await modal.count(), 0);
  const cli = { id: "codebuddy", name: "WorkBuddy", linked: true, path: "C:\\Tools\\codebuddy.cmd",
    version: "2.1.0", state: "timeout", manualReady: false };
  const data = { clis: [cli], onboardingCompleted: false, scannedAt: new Date().toISOString() };
  await page.route("**/api/clis", route => route.fulfill({ json: data }));
  await page.route("**/api/clis/codebuddy/link", route => {
    assert.equal(route.request().method(), "PUT");
    assert.deepEqual(route.request().postDataJSON(), { manualReady: true });
    Object.assign(cli, { manualReady: true, state: "ready" });
    return route.fulfill({ json: data });
  });
  await page.route("**/api/clis/onboarding", route => {
    data.onboardingCompleted = route.request().postDataJSON().completed;
    return route.fulfill({ json: { onboardingCompleted: data.onboardingCompleted } });
  });
  await reloadEmpty();
  assert.equal(await modal.count(), 0);
  cli.linked = false;
  await page.setViewportSize({ width: 375, height: 700 });
  await reloadEmpty();
  await modal.getByText("探测超时").waitFor();
  await button(modal, "标记为已登录").click();
  await modal.getByText("已就绪").waitFor();
  assert.ok(await modal.locator(".s-modal-body").evaluate(el => el.scrollWidth <= el.clientWidth));
  const completed = page.waitForResponse("**/api/clis/onboarding");
  await button(modal, "暂时跳过").click();
  await completed;
  assert.equal(data.onboardingCompleted, true);
  await reloadEmpty();
  assert.equal(await modal.count(), 0);
  await page.keyboard.press("Control+k");
  await page.getByRole("option", { name: "本地 CLI 引导" }).click();
  await modal.getByText("WorkBuddy", { exact: true }).waitFor();
  assert.deepEqual(studio.errors, []);
});
