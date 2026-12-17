import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_REGISTRY } from "../dist-server/adapters/registry.js";
import { DEFAULT_CONFIG, migrateV1ToV2, readCliConfig, readConfig, saveCliConfig, saveConfig } from "../dist-server/configStore.js";
import { parseCodexJobConversation } from "../dist-server/streamParser.js";
import { workspace } from "./workspace.mjs";

function temporaryHome(t) {
  const home = mkdtempSync(join(tmpdir(), "studio-v12-"));
  mkdirSync(join(home, ".triad-studio"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("v1 migration is idempotent and layers new defaults under local paths, roles and permissions", t => {
  const home = temporaryHome(t);
  const dir = join(home, ".triad-studio");
  const configFile = join(dir, "config.json");
  const legacy = {
    schemaVersion: 1, permissions: { codexReadOnly: true }, claude: { warnThresholdPercent: 27 },
    roles: { executor: { cliId: "codebuddy", fallbackCliIds: [] }, reviewer: { enabled: false, onExhausted: "ask" } },
    clis: { codex: { linked: true, customPath: "/old" }, codebuddy: { linked: true, customPath: "/local/buddy" } },
    resolvedRoles: { executor: { cliId: "codex" } }
  };
  writeFileSync(configFile, JSON.stringify(legacy));
  saveCliConfig({ clis: { codex: { customPath: "/local/codex", linked: false } } }, home);
  const migrated = migrateV1ToV2(legacy);
  assert.deepEqual(migrateV1ToV2(migrated), migrated);
  assert.equal(legacy.schemaVersion, 1);
  assert.deepEqual(readConfig(home), migrated);
  const raw = readFileSync(configFile, "utf8");
  assert.equal(JSON.parse(raw).schemaVersion, 2);
  assert.ok(!("clis" in migrated) && !("resolvedRoles" in migrated));
  assert.equal(migrated.claude.maxTimeoutSeconds, DEFAULT_CONFIG.claude.maxTimeoutSeconds);
  assert.equal(migrated.claude.warnThresholdPercent, 27);
  assert.equal(migrated.roles.executor.cliId, "codebuddy");
  assert.deepEqual(migrated.roles.executor.fallbackCliIds, []);
  assert.equal(migrated.roles.reviewer.enabled, false);
  assert.equal(migrated.roles.reviewer.onExhausted, "ask");
  assert.equal(migrated.roles.coordinator.cliId, DEFAULT_CONFIG.roles.coordinator.cliId);
  assert.equal(migrated.permissions.codexReadOnly, true);
  assert.deepEqual(readConfig(home), migrated);
  assert.equal(readFileSync(configFile, "utf8"), raw);
  saveConfig({ gemini: { effort: "low" } }, home);
  saveCliConfig({ clis: { codebuddy: { manualReady: true } } }, home);
  assert.deepEqual(readConfig(home).roles, migrated.roles);
  assert.deepEqual(readCliConfig(home).clis.codex, { customPath: "/local/codex", linked: false });
  assert.equal(readCliConfig(home).clis.codebuddy.customPath, "/local/buddy");
  assert.deepEqual(readdirSync(dir).sort(), ["clis.json", "config.json"]);
});

test("both stores quarantine invalid JSON once and recover independently", t => {
  const home = temporaryHome(t);
  const dir = join(home, ".triad-studio");
  for (const file of ["config.json", "clis.json"]) writeFileSync(join(dir, file), "{broken " + file);
  assert.deepEqual(readConfig(home), DEFAULT_CONFIG);
  assert.deepEqual(readCliConfig(home), { onboardingCompleted: false, clis: {} });
  assert.equal(readConfig(home).schemaVersion, 2);
  saveCliConfig({ onboardingCompleted: true }, home);
  for (const file of ["config.json", "clis.json"]) {
    const backups = readdirSync(dir).filter(name => name.startsWith(file + ".corrupt."));
    assert.equal(backups.length, 1);
    assert.match(backups[0], /\.corrupt\.\d+$/);
    assert.equal(readFileSync(join(dir, backups[0]), "utf8"), "{broken " + file);
    assert.doesNotThrow(() => JSON.parse(readFileSync(join(dir, file), "utf8")));
  }
});

test("live and historical command summaries retain failures, raw PowerShell text and prior turns", async t => {
  const home = temporaryHome(t);
  const prefix = "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command ";
  const commands = Array.from({ length: 20 }, (_, i) => prefix + '"Get-Item file-' + i + '"');
  commands[0] = prefix + '"Get-Item file-0\nGet-Location"';
  const log = commands.map((cmd, i) => "exec\n" + cmd + " in C:\\demo succeeded in 2ms:\nresult-" + i).join("\n");
  writeFileSync(join(home, "meta.json"), '{"status":"completed"}');
  writeFileSync(join(home, "codex.log"), log);
  const parsed = parseCodexJobConversation(home, "history");
  assert.equal(parsed.summaryCounts.commands, 20);
  assert.equal(readFileSync(join(home, "codex.log"), "utf8"), log);
  const { page, snapshot, blocks, load, push, close, errors } = await workspace();
  t.after(close);
  page.setDefaultTimeout(7000);
  snapshot.activeRuns = [];
  snapshot.ledger[0].status = "completed";
  const extra = ["powershell -Command 'ls'", "pwsh -c pwd", "/bin/zsh -lc 'echo z'", '/bin/bash -lc "echo b"',
    "other -Command keep", "/tmp/bash -lc keep"].map((command, i) => ({
      type: "command", id: "extra-" + i, command, exitCode: i === 1 ? 2 : 0, output: "stdout"
    }));
  blocks.splice(0, blocks.length, ...parsed.blocks,
    { type: "user_message", id: "next", target: "gemini", text: "继续" },
    { type: "commentary", id: "break", agent: "codex", title: "间隔", text: "ok" }, ...extra);
  await load();
  const row = name => page.getByRole("button", { name, exact: true });
  const success = row("已运行 20 条命令 · 全部成功");
  const failed = row("已运行 6 条命令 · 1 条失败 · 1 条思考");
  assert.equal(await success.getAttribute("aria-expanded"), "false");
  assert.equal(await failed.getAttribute("aria-expanded"), "false");
  assert.equal(await page.locator(".is-failed > button").count(), 1);
  assert.equal(await page.locator(".cs-disclosure-row").count(), 3);
  await success.click();
  const group = page.locator(".cs-activity-list").first();
  assert.equal(await group.locator(".cs-disclosure-row").count(), 20);
  await row("已运行 Get-Item file-0 · 2ms").click();
  await row("查看原始命令").click();
  assert.equal(await group.locator(".cs-raw-command:visible").textContent(), parsed.blocks[0].command);
  assert.equal(parsed.blocks[0].command, commands[0]);
  await row("收起原始命令").click();
  await success.click();
  await group.locator(".cs-disclosure-row").first().waitFor({ state: "detached" });
  await failed.click();
  const activity = page.locator(".cs-activity-list").last();
  assert.deepEqual(await activity.locator(".cs-disclosure-label").allTextContents(),
    ["思考 · 间隔", "已运行 ls", "已运行 pwd · 退出 2", "已运行 echo z", "已运行 echo b", "已运行 other -Command keep", "已运行 /tmp/bash -lc keep"]);
  await failed.click();
  await activity.locator(".cs-disclosure-label", { hasText: "echo z" }).waitFor({ state: "detached" });
  await row("已运行 pwd · 退出 2").click();
  await activity.getByText("stdout", { exact: true }).waitFor();
  snapshot.ledger[0].status = "running";
  push();
  await row("已运行 /tmp/bash -lc keep").waitFor();
  assert.equal(await success.getAttribute("aria-expanded"), "false");
  assert.equal(await group.locator(".cs-disclosure-row").count(), 0);
  assert.deepEqual(await activity.locator(".cs-disclosure-label").allTextContents(),
    ["已运行 pwd · 退出 2", "已运行 other -Command keep", "已运行 /tmp/bash -lc keep"]);
  assert.ok(await activity.getByText("stdout", { exact: true }).isVisible());
  assert.deepEqual(errors, []);
});

// Every manifest points inside a temporary home, including the unlinked ones.
// This exercises HTTP validation, the queue, the CLI argv and the saved stream.
async function isolatedStudio(t) {
  const home = temporaryHome(t);
  const calls = join(home, "calls.jsonl");
  const linked = ["agy-gemini", "agy-claude", "codex", "codebuddy", "kimi"];
  const clis = {};
  for (const { id } of CLI_REGISTRY) {
    const bin = join(home, id);
    clis[id] = { linked: linked.includes(id), customPath: bin, manualReady: true };
    if (id === "kimi" || (!linked.includes(id) && id !== "qwen")) continue;
    const script = [
      'import fs from "node:fs";',
      'const args = process.argv.slice(2);',
      'if (["--version", "models"].includes(args[0])) { console.log("1.0.0"); process.exit(0); }',
      'const id = ' + JSON.stringify(id) + ';',
      'fs.appendFileSync(' + JSON.stringify(calls) + ', JSON.stringify({id,args}) + "\\n");',
      'if (args.at(-1).includes("本次只做任务分工")) {',
      '  console.log(JSON.stringify({route:"review_then_code",reply:"assigned",codexPrompt:"build",claudePrompt:"review"}));',
      '} else console.log(JSON.stringify({type:"result", result:"completed by " + id}));'
    ].join("\n");
    if (process.platform === "win32") {
      writeFileSync(bin + ".mjs", script);
      writeFileSync(bin + ".cmd", '@node "%~dp0' + id + '.mjs" %*');
      clis[id].customPath += ".cmd";
    } else writeFileSync(bin, "#!" + process.execPath + "\n" + script, { mode: 0o700 });
  }
  saveCliConfig({ clis, onboardingCompleted: true }, home);
  saveConfig({ roles: { executor: { cliId: "codebuddy" } } }, home);
  mkdirSync(join(home, ".codex"));
  writeFileSync(join(home, ".codex/models_cache.json"), JSON.stringify({ models: [
    { slug: "gpt-6.3-astra", display_name: "Astra", supported_reasoning_levels: ["low", "high", "xhigh"] },
    { slug: "local-test", display_name: "Local test", supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra"] }
  ] }));
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const child = spawn(process.execPath, ["dist-server/index.js"], { stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, HOME: home, TRIAD_RUNTIME_DIR: join(home,".gemini/config/plugins/tri-body"), USERPROFILE: home, APPDATA: home, PORT: String(port) } });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
  });
  await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
  const base = "http://127.0.0.1:" + port;
  return { home, base, calls: () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map(JSON.parse) : [] };
}

test("intervene rejects invalid overrides before async acknowledgment or project creation", async t => {
  const { home, base, calls } = await isolatedStudio(t);
  const taskId = "chat-" + randomUUID();
  const send = override => fetch(base + "/api/intervene", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ newChat: true, taskType: "event", text: "go", taskId, respondAsync: true, override })
  });
  for (const invalid of [null, [], "codex", { skipReviewer: "false" }, { executorCliId: "unofficial" },
    { executorCliId: "qwen" }, { executorCliId: "kimi" }, { executorCliId: "codebuddy", effort: "high" },
    { executorCliId: "codex", model: "missing" }, { executorCliId: "codex", model: "gpt-6.3-astra", effort: "ultra" },
    { executorCliId: "codex", model: "--help" }, { permissions: { fullAccess: true } }]) {
    assert.equal((await send(invalid)).status, 400, JSON.stringify(invalid));
  }
  assert.deepEqual(calls(), []);
  assert.ok(!existsSync(join(home, "Documents")));
});

test("a Codex override resumes the original read-only session without relabeling its previous answer", async t => {
  const { home, base } = await isolatedStudio(t);
  const scripts = join(home, ".gemini/config/plugins/tri-body/scripts");
  const job = join(home, ".triad-studio/jobs/previous");
  const session = randomUUID();
  mkdirSync(scripts, { recursive: true });
  mkdirSync(job, { recursive: true });
  writeFileSync(join(job, "meta.json"), JSON.stringify({ id: "previous", cwd: home, status: "completed",
    args: ["exec", "--sandbox", "read-only"], summary: "original task", finishedAt: new Date().toISOString() }));
  writeFileSync(join(job, "codex.log"), "model: original-model\nsession id: " + session + "\nuser\noriginal task\n");
  writeFileSync(join(job, "output.txt"), "original answer");
  writeFileSync(join(scripts, "codex-exec-shim.mjs"), [
    'import fs from "node:fs";',
    'fs.writeFileSync("resume.json", JSON.stringify({ argv: process.argv, mode: process.env.TRIAD_STUDIO_CODEX }));',
    'fs.writeFileSync(process.argv[process.argv.indexOf("-o") + 1], "revised answer");'
  ].join("\n"));
  const result = await fetch(base + "/api/intervene", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskId: "previous", taskType: "codex-job", text: "continue", target: "codex",
      override: { executorCliId: "codex", model: "local-test", effort: "max" } }) });
  assert.equal(result.status, 200, await result.text());
  for (let i = 0; i < 100 && JSON.parse(readFileSync(join(job, "meta.json"), "utf8")).status === "running"; i++) await delay(30);
  const { argv, mode } = JSON.parse(readFileSync(join(home, "resume.json"), "utf8"));
  assert.equal(mode, "read-only");
  assert.equal(argv.at(-2), session);
  assert.equal(argv[argv.indexOf("--model") + 1], "local-test");
  assert.ok(argv.includes('model_reasoning_effort="max"'));
  const stream = await (await fetch(base + "/api/stream/codex-job/previous")).json();
  assert.ok(stream.blocks.some(b => b.model === "original-model" && b.markdown === "original answer"));
  assert.ok(stream.blocks.some(b => b.model === "local-test" && b.markdown === "revised answer"));
});

test("Playwright changes the executor, drags and keys the effort slider, then restores defaults on the next turn", async t => {
  // Drain outstanding UI probes before the isolated API server is torn down.
  const { page, load, close, errors } = await workspace();
  t.after(async () => {
    try { await page.unrouteAll({ behavior: "wait" }); }
    finally { await close(); }
  });
  const { home, base, calls } = await isolatedStudio(t);
  const saved = () => ["config.json", "clis.json"].map(file => readFileSync(join(home, ".triad-studio", file), "utf8"));
  const before = saved();
  const taskId = "chat-" + randomUUID();
  const timestamp = new Date().toISOString();
  mkdirSync(join(home, ".triad-studio/chats"), { recursive: true });
  mkdirSync(join(home, ".triad-studio/interventions"), { recursive: true });
  writeFileSync(join(home, ".triad-studio/chats", taskId + ".json"), JSON.stringify({
    id: taskId, cwd: home, timestamp, updated: timestamp, summary: "Example", status: "completed", model: "test"
  }));
  writeFileSync(join(home, ".triad-studio/interventions", taskId + ".jsonl"),
    JSON.stringify({ id: "seed", text: "Example", target: "note", ts: timestamp, status: "completed" }));
  page.setDefaultTimeout(10000);
  const requests = [];
  await page.route("**/api/**", async route => {
    const { pathname, search } = new URL(route.request().url());
    if (pathname === "/api/intervene") requests.push(route.request().postDataJSON());
    await route.fulfill({ response: await route.fetch({ headers: { ...route.request().headers(), origin: new URL(base).origin }, url: base + pathname + search }) });
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const choose = async (label, option) => {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  const input = page.locator(".sp-draft textarea");
  const send = async text => {
    await input.fill(text);
    const pending = page.waitForResponse("**/api/intervene");
    await input.press("Enter");
    const response = await pending;
    assert.equal(response.status(), 202, await response.text());
  };
  await load();
  await button("添加项目").click();
  const pill = page.locator(".sp-composer-model");
  assert.match(await pill.innerText(), /WorkBuddy/);
  const loaded = Promise.all(["clis", "models"].map(name => page.waitForResponse("**/api/" + name)));
  await pill.click();
  await loaded;
  await page.locator(".sp-picker-title").click();
  await page.getByRole("combobox", { name: "执行 CLI" }).click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), ["Gemini", "Claude AGY", "Codex", "WorkBuddy"]);
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  const slider = page.getByRole("slider", { name: "推理强度" });
  assert.equal(await slider.getAttribute("aria-valuemax"), "2");
  await choose("模型", "Local test");
  assert.equal(await slider.getAttribute("aria-valuemax"), "5");
  const now = () => slider.getAttribute("aria-valuetext");
  for (const [key, value] of [["Home", "低"], ["ArrowRight", "中"], ["End", "超高"], ["ArrowLeft", "最高"]]) {
    await slider.press(key);
    assert.equal(await now(), value);
  }
  const bounds = await page.locator(".sp-effort-rail").boundingBox();
  await page.mouse.click(bounds.x + bounds.width * .4, bounds.y + bounds.height / 2);
  assert.equal(await now(), "高");
  await button("重置为默认").click();
  assert.equal(await slider.count(), 0);
  assert.match(await pill.innerText(), /WorkBuddy/);
  await choose("执行 CLI", "Codex");
  await choose("模型", "Local test");
  const rail = await page.locator(".sp-effort-rail").boundingBox();
  await page.mouse.move(rail.x, rail.y);
  await page.mouse.down();
  await page.mouse.move(rail.x + rail.width, rail.y, { steps: 12 });
  assert.equal(await now(), "超高");
  await page.mouse.up();
  await page.getByRole("switch", { name: "本轮顾问评审" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "本轮模型与推理强度" }).waitFor({ state: "detached" });
  assert.equal((await pill.innerText()).trim(), "Codex · Local test");
  assert.equal(await pill.locator(".sp-override").count(), 1);
  await send("first");
  await page.getByText("completed by codex", { exact: true }).waitFor();
  assert.deepEqual(requests[0].override, { executorCliId: "codex", model: "local-test", effort: "ultra", skipReviewer: true });
  assert.deepEqual(calls().map(c => c.id), ["agy-gemini", "codex"]);
  assert.ok(calls()[1].args.includes('model_reasoning_effort="ultra"'));
  assert.ok(calls()[1].args.includes("local-test"));
  const stream = await (await fetch(base + "/api/stream/event/" + requests[0].taskId)).json();
  assert.deepEqual(stream.blocks.find(b => b.type === "user_message").override, requests[0].override);
  assert.ok(stream.blocks.some(b => b.cliId === "codex" && b.model === "local-test" && b.markdown === "completed by codex"));
  assert.match(await pill.innerText(), /WorkBuddy/);
  await pill.click();
  await choose("执行 CLI", "Gemini");
  await slider.press("Home");
  await send("second");
  await page.getByText("completed by agy-gemini", { exact: true }).waitFor();
  assert.equal(requests[1].override.executorCliId, "agy-gemini");
  assert.ok(calls().at(-1).args.includes("gemini-4-neon-low"));
  await send("third");
  await page.getByText("completed by codebuddy", { exact: true }).waitFor();
  assert.ok(!("override" in requests[2]));
  assert.deepEqual(calls().slice(-3).map(c => c.id), ["agy-gemini", "agy-claude", "codebuddy"]);
  assert.deepEqual(saved(), before);
  assert.deepEqual(errors, []);
});
