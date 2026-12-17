import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Scheduler, nextCron } from "../dist-server/scheduler.js";
import { buildDiagnostics, recentErrors } from "../dist-server/diagnostics.js";
import { scanExtensions } from "../dist-server/extensions.js";
import { CLI_REGISTRY } from "../dist-server/adapters/registry.js";
import { DEFAULT_CONFIG, saveCliConfig } from "../dist-server/configStore.js";
import { workspace } from "./workspace.mjs";

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "studio-v13-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const file = path.join(home, ".triad-studio/schedules.json");
  const spec = { name: "Check", cliId: "codex", prompt: "review", cwd: home, intervalMinutes: 10 };
  return { home, write, spec, file };
}

test("five-field local cron handles ranges, lists, steps, leap days, Sunday and invalid dates", () => {
  const time = (day, hour, minute) => new Date(2024, 0, day, hour, minute).getTime();
  assert.equal(nextCron("*/15 9-17 * JAN MON-FRI", time(5, 17, 45)), time(8, 9, 0));
  assert.equal(nextCron("0,30 11 * * 7", time(7, 11, 0)), time(7, 11, 30));
  assert.equal(nextCron("0 0 29 2 *", time(1, 0, 0)), new Date(2024, 1, 29).getTime());
  assert.equal(nextCron("0 0 8 * 0", time(6, 0, 0)), time(7, 0, 0));
  for (const invalid of ["* * *", "* 24 * * *", "* * 31 2 *", "*/0 * * * *", "* * * * 8", "4-1 * * * *"]) {
    assert.throws(() => nextCron(invalid, Date.now()), /Cron/);
  }
});

test("scheduler quarantines corruption, requires explicit write consent and only catches up on demand", async t => {
  const { file, write, spec } = fixture(t);
  write(".triad-studio/schedules.json", "{broken");
  let time = Date.now();
  let runs = 0;
  const options = { file, now: () => time, execute: async () => { runs++; } };
  let scheduler = new Scheduler(options);
  assert.deepEqual(scheduler.list(), []);
  assert.match(fs.readdirSync(path.dirname(file))[0], /^schedules.json.corrupt.\d+$/);
  const task = scheduler.save(spec);
  assert.equal(task.write, false);
  assert.throws(() => scheduler.save({ ...spec, write: true }), /授权/);
  assert.throws(() => scheduler.save({ write: "true", confirmWrite: true }, task.id));
  assert.throws(() => scheduler.save({ cliId: "/bin/sh" }, task.id));
  const writable = scheduler.save({ ...spec, write: true, confirmWrite: true });
  assert.throws(() => scheduler.save({ prompt: "replace" }, writable.id), /授权/);
  scheduler.save({ ...spec, enabled: false });
  time += 24 * 3600000;
  scheduler = new Scheduler(options);
  scheduler.tick();
  assert.deepEqual(scheduler.list().map(item => item.status), ["missed", "missed", "idle"]);
  assert.equal(runs, 0);
  await scheduler.run(task.id).done;
  scheduler.save({ ignoreMissed: true }, writable.id);
  scheduler.tick();
  assert.equal(runs, 1);
  assert.ok(scheduler.list().slice(0, 2).every(item => Date.parse(item.nextRunAt) > time));
  assert.equal(fs.readdirSync(path.dirname(file)).some(name => name.endsWith(".tmp")), false);
});

test("timer and manual runs share two slots, skip overlaps and pause after three consecutive failures", async t => {
  const { file, spec } = fixture(t);
  let time = Date.now();
  const finish = [];
  const scheduler = new Scheduler({ file, now: () => time, execute: (_task, timeout) => {
    assert.equal(timeout, 600000);
    return new Promise(resolve => finish.push(resolve));
  } });
  const [one, two, three] = [1, 2, 3].map(() => scheduler.save(spec));
  time += 600000;
  scheduler.tick();
  scheduler.tick();
  assert.equal(finish.length, 2);
  assert.throws(() => scheduler.run(one.id), /运行中/);
  assert.throws(() => scheduler.run(three.id), /并发/);
  assert.throws(() => scheduler.remove(two.id), /运行中/);
  finish.splice(0).forEach(resolve => resolve());
  await delay(0);
  scheduler.tick();
  assert.equal(finish.length, 1);
  finish.shift()("TIMEOUT");
  await delay(0);
  for (let i = 0; i < 2; i++) {
    const { done } = scheduler.run(three.id);
    finish.shift()("TIMEOUT");
    await done;
  }
  const paused = scheduler.list()[2];
  assert.equal(paused.enabled, false);
  assert.equal(paused.consecutiveFailures, 3);
  assert.equal(paused.lastError, "TIMEOUT");
  assert.equal(new Scheduler({ file }).list()[2].enabled, false);
  assert.equal(scheduler.save({ enabled: true }, three.id).consecutiveFailures, 0);
});

test("diagnostics only emits public fields even if probes, model IDs and errors contain private data", () => {
  const sensitive = [os.homedir(), os.userInfo().username, process.cwd(), process.env.PATH, "private transcript", "sk-secret-abcdef"];
  const raw = sensitive.join(" ");
  const clis = [{ id: "codex", state: "ready", version: "codex-cli 1.2.3 " + raw, path: raw, customPath: raw },
    { id: "qwen", version: raw, state: raw }, { id: raw, version: raw }];
  const roles = { ...DEFAULT_CONFIG.roles, coordinator: { cliId: raw, model: os.userInfo().username },
    executor: { cliId: "codex", model: "gpt-6.3-astra", effort: raw },
    reviewer: { cliId: "agy-claude", model: "sk-secret-abcdef" } };
  const errors = recentErrors(Array.from({ length: 15 }, () => ({ status: "failed", summary: raw, kind: raw, cwd: raw })));
  errors.unshift({ id: "slow", kind: "chat", status: "failed" }, { id: raw, kind: "chat", status: "failed" });
  const report = buildDiagnostics(clis, roles, errors, id => id === "slow" ? "TIMEOUT" : raw);
  assert.deepEqual(report.errors[0], { type: "chat", code: "TIMEOUT" });
  assert.deepEqual(report.errors[1], { type: "chat", code: "FAILED" });
  assert.equal(report.clis.length, CLI_REGISTRY.length);
  assert.equal(report.clis.find(cli => cli.id === "codex").version, "1.2.3");
  assert.equal(report.roles.executor.model, "gpt-6.3-astra");
  assert.equal(report.errors.length, 10);
  for (const value of sensitive) assert.ok(!JSON.stringify(report).includes(value));
});

test("extensions project names and command basenames only, ignore symlinks and never run an MCP", async t => {
  const { home, write } = fixture(t);
  const secret = "very-private-123";
  const marker = path.join(home, "executed");
  const command = write("bin/local-tool", "#!/bin/sh\ntouch " + marker);
  fs.chmodSync(command, 0o700);
  const skill = "---\r\nname: 'draft-paper'\r\ndescription: " + secret + "\r\n---\r\n" + secret;
  const file = write(".gemini/config/plugins/demo/skills/paper/SKILL.md", skill);
  write(".claude/skills/ui/SKILL.md", "---\nname: ui-check\n---\n");
  write(".gemini/config/skills/docs/SKILL.md", "---\nname: docs\n---\n");
  write(".gemini/config/plugins/demo/.mcp.json", { files: { command: "node --key=" + secret, headers: { token: secret } } });
  write(".gemini/settings.json", { mcpServers: { remote: { url: secret, headers: { Authorization: secret } } } });
  write(".claude.json", { mcpServers: { local: { command, args: [secret], env: { TOKEN: secret }, key: secret } } });
  const toml = '[mcp_servers."my.db"]\ncommand = "/usr/bin/npx" # cli\nargs = ["' + secret +
    '"]\n[mcp_servers."my.db".env]\ncommand = "' + secret + '"\n[mcp_servers.docs]\nurl = "' + secret + '"';
  const config = write(".codex/config.toml", toml);
  write("private/SKILL.md", "---\nname: should-never-appear\n---");
  fs.symlinkSync(path.join(home, "private"), path.join(home, ".claude/skills/link"), "junction");
  const result = await scanExtensions(home);
  assert.deepEqual(result.skills.map(s => s.name).sort(), ["docs", "draft-paper", "ui-check"]);
  assert.deepEqual(result.mcp.map(item => [item.name, item.command]), [
    ["local", "local-tool"], ["docs", undefined], ["my.db", "npx"], ["files", "node"], ["remote", undefined]
  ]);
  for (const value of [secret, home, "env", "args", "headers", "key", "url"]) assert.ok(!JSON.stringify(result).includes(value));
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.readFileSync(file, "utf8"), skill);
  assert.equal(fs.readFileSync(config, "utf8"), toml);
});

function mockCodex(home, write, script) {
  const file = write("fake-codex.cjs", "#!" + process.execPath + "\n" + script);
  fs.chmodSync(file, 0o700);
  const bin = process.platform === "win32" ? write("fake.cmd", '@node "%~dp0fake-codex.cjs" %*') : file;
  saveCliConfig({ clis: Object.fromEntries(CLI_REGISTRY.map(({ id }) => [id, id === "codex" ?
    { linked: true, manualReady: true, customPath: bin } : { customPath: path.join(home, "absent") }])) }, home);
}

test("a hung scheduled CLI times out, records the failure and frees its slot", t => {
  const { home, write, spec } = fixture(t);
  mockCodex(home, write, "setInterval(() => {}, 1000);");
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { Scheduler } from "./dist-server/scheduler.js";
    import { readInterventions } from "./dist-server/collectors.js";
    const scheduler = new Scheduler({ concurrency: 1, timeoutMs: 250 });
    const { id } = scheduler.save(${JSON.stringify(spec)});
    const first = await scheduler.run(id).done;
    const second = await scheduler.run(id).done;
    console.log(JSON.stringify([first.lastError, readInterventions(first.lastTaskId).at(-1).status, second.consecutiveFailures]));
  `], { timeout: 8000, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.deepEqual(JSON.parse(output), ["TIMEOUT", "failed", 2]);
});

async function apiServer(t, home) {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  reservation.close();
  await once(reservation, "close");
  const child = spawn(process.execPath, ["dist-server/index.js"], { stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, PORT: String(port), HOME: home, USERPROFILE: home, APPDATA: home } });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); }
  });
  await once(child.stdout, "data", { signal: AbortSignal.timeout(8000) });
  return async (route, method = "GET", body, status = 200) => {
    const response = await fetch("http://127.0.0.1:" + port + "/api/" + route, { method,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  };
}

test("schedule API CRUD, direct read-only CLI, durable Ledger, diagnostics and extensions", async t => {
  const { home, spec, write } = fixture(t);
  mockCodex(home, write, `
    const fs = require("node:fs");
    if (process.argv.includes("--version")) console.log("codex 1.2.3 " + process.env.HOME);
    else {
      fs.writeFileSync(process.env.HOME + "/argv", JSON.stringify([process.cwd(), ...process.argv.slice(2)]));
      console.log("private-reply");
    }
  `);
  const api = await apiServer(t, home);
  assert.deepEqual((await api("schedules")).schedules, []);
  await api("schedules", "POST", { ...spec, write: true }, 400);
  const { schedule } = await api("schedules", "POST", spec, 201);
  assert.equal(schedule.write, false);
  const route = "schedules/" + schedule.id;
  const updated = await api(route, "PUT", { cron: "0 9 * * *" });
  assert.equal(updated.schedule.intervalMinutes, undefined);
  const started = await api(route + "/run", "POST", {}, 202);
  const id = started.schedule.lastTaskId;
  for (let i = 0; i < 100 && (await api("schedules")).schedules[0].status === "running"; i++) await delay(30);
  const args = JSON.parse(fs.readFileSync(path.join(home, "argv"), "utf8"));
  assert.equal(fs.realpathSync(args[0]), fs.realpathSync(home));
  assert.equal(args.at(-1), spec.prompt);
  assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
  const entry = (await api("snapshot")).ledger.find(item => item.id === id);
  assert.equal(entry.status, "completed");
  assert.equal(entry.cliId, "codex");
  assert.equal(entry.summary, spec.name);
  assert.ok((await api("stream/event/" + id)).blocks.some(block => block.markdown === "private-reply"));
  const report = JSON.stringify(await api("diagnostics"));
  assert.ok(!report.includes(home) && !report.includes("private-reply") && !report.includes("fake-codex"));
  assert.deepEqual(await api("extensions"), { skills: [], mcp: [] });
  await api(route, "DELETE");
  await api(route + "/run", "POST", {}, 404);
  assert.deepEqual((await api("schedules")).schedules, []);
});

const button = (root, name) => root.getByRole("button", { name, exact: true });

test("Playwright opens all three tools from ⌘K, the sidebar and settings, filters sources and previews the exact local download", async t => {
  const { page, load, close, errors } = await workspace();
  t.after(close);
  page.setDefaultTimeout(6000);
  let scans = 0;
  await page.route("**/api/extensions", route => {
    scans++;
    return route.fulfill({ json: { skills: [{ name: "paper", source: "Claude" }],
      mcp: [{ name: "docs", command: "npx", source: "Codex" }] } });
  });
  await page.route("**/api/diagnostics", route => route.fulfill({
    json: buildDiagnostics([], DEFAULT_CONFIG.roles, [])
  }));
  const tasks = [];
  await page.route("**/api/schedules", route => {
    const request = route.request();
    if (request.method() === "POST") {
      tasks.push({ ...request.postDataJSON(), enabled: true, status: "idle", id: String(tasks.length), nextRunAt: new Date().toISOString() });
      return route.fulfill({ json: { schedule: tasks.at(-1) }, status: 201 });
    }
    return route.fulfill({ json: { schedules: tasks } });
  });
  await load();
  await button(page, "添加项目").click();
  async function checkDirectory(expected) {
    await button(page, "定时任务").click();
    const modal = page.getByRole("dialog", { name: "定时任务" });
    await modal.getByLabel("任务名称").waitFor();
    assert.equal(await modal.getByLabel("项目目录").inputValue(), expected);
    assert.ok(await modal.evaluate(el => {
      const r = el.getBoundingClientRect();
      return Math.abs(r.x + r.width/2 - innerWidth/2) < 2 && Math.abs(r.y + r.height/2 - innerHeight/2) < 12;
    }));
    await button(modal, "关闭").click();
    await page.keyboard.press("Meta+k");
    await page.getByRole("option", { name: "新建结构化任务单" }).click();
    assert.equal(await page.getByRole("dialog").getByRole("textbox", {name:"工作目录"}).inputValue(), expected);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
  }
  await checkDirectory("");
  await button(page, "输入路径").click();
  await page.getByLabel("项目目录").fill("/demo/another-project");
  await checkDirectory("/demo/another-project");
  const tools = ["定时任务", "已安装 Skills 与 MCP", "诊断与反馈"];
  for (const name of tools) {
    await page.keyboard.press("Meta+k");
    await page.getByRole("option", { name }).click();
    const panel = page.getByRole("dialog", { name, exact: true });
    await panel.waitFor();
    if (name === tools[0]) {
      for (const write of [false, true]) {
        if (write) await button(page,"定时任务").click();
        await panel.getByLabel("任务名称").fill("daily-" + write);
        await panel.getByLabel("提示词").fill("Check the diff");
        const consent = panel.getByRole("checkbox");
        assert.equal(await consent.isChecked(), false);
        if (write) await consent.check();
        await button(panel, "创建任务").click();
        await panel.waitFor({ state: "hidden" });
        const group = page.locator(".sp-project-group", {hasText:"another-project"});
        const row = group.locator(".sp-schedule-row", {hasText:"daily-"+write});
        await row.getByText(write ? /读写/ : /只读/).waitFor();
        assert.equal(await row.isVisible(),true);
        if (!write) await group.locator(".sp-project-toggle").click();
        assert.equal(tasks.at(-1).write, write);
        assert.equal(tasks.at(-1).confirmWrite, write);
      }
      await page.reload();
      await page.locator(".sp-schedule-row", {hasText:"daily-false"}).click();
      await panel.getByText("Check the diff", {exact:true}).waitFor();
      await button(panel, "编辑").click();
      assert.equal(await panel.getByLabel("任务名称").inputValue(), "daily-false");
    } else if (name === tools[1]) {
      await panel.getByText("paper").waitFor();
      await panel.getByRole("combobox").click();
      await page.getByRole("option", { name: "Codex" }).click();
      assert.equal(await panel.getByText("paper").count(), 0);
      await panel.getByText("npx").waitFor();
      const count = scans;
      await Promise.all([page.waitForResponse("**/api/extensions"), button(panel, "刷新").click()]);
      assert.ok(scans > count);
    } else {
      const preview = await panel.locator("pre").textContent();
      assert.match(preview, /## CLI/);
      await button(panel, "复制脱敏诊断").click();
      await panel.getByRole("status").waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), preview);
      const [download] = await Promise.all([page.waitForEvent("download"), button(panel, "下载本地 .md").click()]);
      assert.equal(fs.readFileSync(await download.path(), "utf8"), preview);
      assert.equal(await panel.getByRole("link").getAttribute("href"), "https://github.com/JaneEric/triad-studio/issues");
    }
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
  }
  await button(page,"定时任务").click();
  await button(page.getByRole("dialog",{name:"定时任务"}),"关闭").click();
  await button(page, "设置").click();
  const settings = page.getByRole("dialog", { name: "设置" });
  await settings.getByRole("tab",{name:"通用"}).click();
  await settings.getByRole("group", {name:"背景主题"}).waitFor();
  assert.equal(await settings.getByText("主题色", {exact:true}).count(), 0);
  assert.equal(await settings.locator(".sp-swatches, [data-color]").count(), 0);
  await settings.getByText(/本机 127.0.0.1/).waitFor();
  for (const name of tools.slice(1)) {
    await button(settings, name).click();
    const panel = page.getByRole("dialog", { name, exact: true });
    await button(panel, "关闭").click();
    await panel.waitFor({ state: "hidden" });
  }
  assert.deepEqual(errors, []);
});

test("Playwright presets fill the actual composer without sending or discarding draft text", async t => {
  const { page, load, close, errors, sent, snapshot } = await workspace();
  t.after(close);
  page.setDefaultTimeout(6000);
  await load();
  await button(page, "添加项目").click();
  const input = page.locator(".sp-new-chat textarea");
  for (const [name, keyword] of [["代码开发与排障", "复现"], ["论文与数据分析", "研究问题"],
    ["自媒体素材与脚本", "短视频"], ["UI 界面与方案评审", "视觉层级"]]) {
    await button(page, name).click();
    assert.ok((await input.inputValue()).includes(keyword));
    assert.equal(await input.evaluate(el => document.activeElement === el), true);
    assert.equal(await button(page, "发送").isEnabled(), true);
  }
  assert.equal(sent.length, 0);
  await input.fill("Draft");
  await button(page, "代码开发与排障").click();
  const draft = await input.inputValue();
  assert.match(draft, /^Draft\n.*复现/);
  await Promise.all([page.waitForResponse("**/api/intervene"), input.press("Enter")]);
  assert.equal(sent[0].text, draft);
  snapshot.ledger = [];
  snapshot.activeRuns = [];
  snapshot.projects = [];
  await page.reload();
  await page.locator(".sp-new-chat .sp-local-note").waitFor();
  assert.equal(await page.locator(".sp-scenes button").count(), 4);
  assert.equal(await input.inputValue(), "");
  assert.deepEqual(errors, []);
});
