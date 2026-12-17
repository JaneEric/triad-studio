import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CLI_REGISTRY, getManifest, recoverAgyAnswer } from "../dist-server/adapters/registry.js";
import { discoverClis, readCliConfig, resolveCli, resolveCliPath, saveCliConfig } from "../dist-server/adapters/discover.js";
import { runAdapter } from "../dist-server/adapters/runner.js";

function workspace(t) {
  const home = mkdtempSync(join(tmpdir(), "studio-adapters-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  function file(relative, text) {
    const target = join(home, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { mode: 0o700 });
    return target;
  }
  function cli(name, code) {
    if (process.platform === "win32") {
      file(name + ".mjs", code);
      return file(name + ".cmd", '@node "%~dp0' + name.split("/").at(-1) + '.mjs" %*');
    }
    return file(name, "#!/usr/bin/env node\n" + code);
  }
  return { home, file, cli, searchPath: join(home, "bin") };
}

test("registry has exactly five tier 1 and eight tier 2 official CLI manifests", () => {
  const expected = {
    "agy-gemini": ["agy"], "agy-claude": ["agy"], codex: ["codex"], "claude-code": ["claude"],
    "gemini-cli": ["gemini"], qwen: ["qwen"], kimi: ["kimi"], codebuddy: ["codebuddy"],
    copilot: ["copilot"], "cursor-agent": ["cursor-agent", "agent"], opencode: ["opencode"],
    trae: ["traecli", "trae"], iflow: ["iflow"]
  };
  assert.deepEqual(CLI_REGISTRY.map(m => m.id), Object.keys(expected));
  assert.equal(getManifest("codebuddy").name, "WorkBuddy");
  for (const [index, m] of CLI_REGISTRY.entries()) {
    assert.equal(m.tier, index < 5 ? 1 : 2);
    assert.deepEqual(m.bins, expected[m.id]);
    for (const key of ["name", "vendor", "installHint", "loginHint", "knownPaths"]) assert.ok(m[key].length);
    for (const key of ["detectAuth", "buildArgs", "parseEvent"]) assert.equal(typeof m[key], "function");
    assert.ok(m.capabilities.roles.length);
  }
});

test("read-only by default, explicit write and platform-specific arguments keep prompts intact", () => {
  const prompt = 'a b "原样"\n$(echo no)';
  const modes = {
    "agy-gemini": ["plan", "auto"], "agy-claude": ["plan", "auto"], codex: ["read-only", "workspace-write"],
    "claude-code": ["plan", "acceptEdits"], "gemini-cli": ["plan", "auto_edit"], qwen: ["plan", "auto-edit"],
    kimi: ["--plan"], codebuddy: ["plan", "acceptEdits"], copilot: ["--plan", "--allow-tool=write"],
    "cursor-agent": ["ask", "--force"], opencode: ["plan", "build"], trae: ["read-only", "workspace-write"],
    iflow: ["plan", "autoEdit"]
  };
  for (const m of CLI_REGISTRY) {
    const read = m.buildArgs({ prompt, autoApprove: true });
    const write = m.buildArgs({ prompt, write: true });
    const [safe, edit] = modes[m.id];
    assert.ok(read.includes(safe) && !write.includes(safe), m.id);
    if (edit) assert.ok(write.includes(edit) && !read.includes(edit), m.id);
    assert.doesNotMatch(read.join(" "), /dangerously|--yolo|--force/);
    assert.equal(read.at(-1), prompt);
    assert.equal(write.at(-1), prompt);
  }
  assert.deepEqual(getManifest("opencode").buildArgs({ prompt }).slice(0, 3), ["run", "--format", "json"]);
  const codex = getManifest("codex");
  const windows = codex.buildArgs({ prompt, cwd: "C:/Work Space/../desk", effort: "high" }, "win32");
  assert.ok(windows.includes("C:\\desk"));
  assert.ok(windows.includes('model_reasoning_effort="high"'));
  assert.ok(codex.buildArgs({ prompt, cwd: "/demo/a/../b" }, "darwin").includes("/demo/b"));
  const agy = getManifest("agy-gemini");
  assert.deepEqual(agy.buildArgs({ prompt, effort: "max", model: "gemini-4-carbon", plainText: true,
    write: true, autoApprove: true, disableSlashCommands: true }), [
    "--model", "gemini-4-carbon-high", "--effort", "max", "--mode", "auto",
    "--dangerously-skip-permissions", "--disable-slash-commands", "-p", prompt
  ]);
  assert.equal(agy.buildArgs({ prompt, effort: "max" })[1], "gemini-4-neon-xhigh");
  assert.match(getManifest("agy-claude").buildArgs({ prompt })[1], /^claude-/);
});

test("parseEvent normalizes assistant, tool, result, error and ordinary text records", () => {
  const cases = [
    ["codex", { type: "item.completed", item: { type: "agent_message", text: "answer" } }, "text", "answer", true],
    ["codex", { type: "item.started", item: { type: "command_execution", command: "pwd" } }, "tool", "pwd"],
    ["agy-claude", { type: "assistant", message: { content: [{ type: "text", text: "a" }, { text: "b" }] } }, "text", "ab"],
    ["claude-code", { type: "stream_event", event: { delta: { text: "piece" } } }, "text", "piece"],
    ["gemini-cli", { type: "message", role: "assistant", content: "hi" }, "text", "hi"],
    ["kimi", { role: "assistant", content: [{ type: "text", text: "reply" }] }, "text", "reply"],
    ["codebuddy", { type: "result", result: "ok" }, "result", "ok"],
    ["copilot", { type: "assistant.message", data: { content: "hi" } }, "text", "hi", true],
    ["copilot", { type: "user.message", data: { content: "echo" } }, "status", "user.message"],
    ["copilot", { type: "assistant.reasoning_delta", data: { deltaContent: "ignore" } }, "status", "assistant.reasoning_delta"],
    ["opencode", { type: "text", part: { text: "done" } }, "text", "done"],
    ["codex", { type: "turn.failed", error: { message: "failed" } }, "error", "failed"]
  ];
  for (const [id, raw, type, text, complete] of cases) {
    assert.deepEqual(getManifest(id).parseEvent(JSON.stringify(raw)), { type, text, raw, stream: "stdout",
      ...(complete && { complete }) });
  }
  const { parseEvent } = getManifest("iflow");
  assert.equal(parseEvent("   "), null);
  assert.equal(parseEvent("{incomplete").text, "{incomplete");
  assert.equal(parseEvent("diagnostic", "stderr").stream, "stderr");
});

test("both Antigravity models separate response deltas, tools, status and terminal results", () => {
  for (const id of ["agy-gemini", "agy-claude"]) {
    const parse = raw => getManifest(id).parseEvent(JSON.stringify(raw));
    const step = (step_type, fields) => parse({ event: "step_update", step_update: { step_type, ...fields } });
    assert.equal(parse({event:"init", init:{tools:["internal"]}}).type, "status");
    for (const type of ["user_input", "thinking", "tool_result"]) {
      assert.equal(step(type, {text_delta:"not an answer"}).type, "status");
    }
    assert.equal(step("tool_call", {tool_name:"read_file"}).type, "tool");
    for (const text of ["**建议", "：**", "\n\n", "保留换行"]) {
      const delta = step("agent_response", {text_delta:text});
      assert.equal(delta.type, "text");
      assert.equal(delta.text, text);
    }
    const final = parse({event:"result",result:{status:"SUCCESS",response:"**建议：**\n\n保留换行",usage:{}}});
    assert.equal(final.type, "result");
    assert.equal(final.text, "**建议：**\n\n保留换行");
    const failure = parse({event:"result",result:{status:"ERROR",error:{message:"quota exhausted"}}});
    assert.equal(failure.type, "error");
    assert.equal(failure.text, "quota exhausted");
  }
});

test("old AGY streams without a final snapshot recover deltas without rewriting ordinary examples", () => {
  const frames = [
    {event:"init",conversation_id:"test",init:{}},
    ...["第一段", "\n\n", "第二段"].map(text_delta =>
      ({event:"step_update",step_update:{step_type:"agent_response",text_delta}}))
  ].map(frame => JSON.stringify(frame)).join("\r\n");
  assert.equal(recoverAgyAnswer(frames), "第一段\n\n第二段");
  for (const sample of ['{"event":"result","result":{"response":"abc"}}', "~~~json\n" + frames + "\n~~~", frames + "\n以上是示例"]) {
    assert.equal(recoverAgyAnswer(sample), sample);
  }
});

test("runner streams split JSONL, CRLF, UTF-8 and the last unterminated line", async t => {
  const { cli } = workspace(t);
  const bin = cli("fake cli", `
    const bytes = Buffer.from(JSON.stringify({type:"text",part:{text:"中文"}})+"\\r\\n");
    const at = bytes.indexOf("中") + 1;
    process.stdout.write(bytes.subarray(0,at));
    setTimeout(() => {
      process.stdout.write(bytes.subarray(at));
      process.stdout.write("next\\nlast");
      process.stderr.write("warning");
    }, 20);
  `);
  const events = [];
  const result = await runAdapter({ id: "opencode", bin, prompt: "hello", onEvent: event => events.push(event) });
  assert.ok(result.ok);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "warning");
  assert.deepEqual(events.filter(e => e.stream === "stdout").map(e => e.text), ["中文", "next", "last"]);
  assert.equal(events.find(e => e.stream === "stderr").text, "warning");
});

test("OAuth prompts on either pipe stop immediately, even split, colored and without newline", async t => {
  const { cli } = workspace(t);
  for (const [stream, first, last] of [
    ["stderr", "Authentica", "tion required"], ["stdout", "Waiting for ", "\u001b[31mauthentication\u001b[0m"]
  ]) {
    const bin = cli(stream, `
      process.${stream}.write(${JSON.stringify(first)});
      setTimeout(() => process.${stream}.write(${JSON.stringify(last)}), 30);
      setInterval(() => {}, 1000);
    `);
    const start = Date.now();
    const result = await runAdapter({ id: "qwen", bin, prompt: "hello", timeoutMs: 4000 });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "AUTH_REQUIRED");
    assert.ok(Date.now() - start < 2000);
  }
});

test("timeout, early cancellation, streaming cancellation and nonzero exit are distinct", async t => {
  const { home, cli } = workspace(t);
  const bin = cli("wait", 'console.log("running"); setInterval(() => {}, 1000)');
  const request = { id: "codex", bin, prompt: "test" };
  assert.equal((await runAdapter({ ...request, timeoutMs: 100 })).error.code, "TIMEOUT");
  const controller = new AbortController();
  const cancelled = await runAdapter({ ...request, signal: controller.signal, onEvent: () => controller.abort() });
  assert.equal(cancelled.error.code, "CANCELLED");
  assert.match(cancelled.stdout, /running/);
  const missing = join(home, "missing");
  assert.equal((await runAdapter({ ...request, bin: missing, signal: controller.signal })).error.code, "CANCELLED");
  assert.equal((await runAdapter({ ...request, bin: missing })).error.code, "SPAWN_ERROR");
  const failed = await runAdapter({ ...request, bin: cli("error", 'console.error("bad"); process.exitCode=42') });
  assert.equal(failed.exitCode, 42);
  assert.equal(failed.error.code, "EXIT_ERROR");
  assert.equal(failed.error.message, "bad");
});

test("clis.json saves only preferences, merges updates, clears overrides and tolerates corrupt data", t => {
  const { home, file } = workspace(t);
  const empty = { onboardingCompleted: false, clis: {} };
  assert.deepEqual(readCliConfig(home), empty);
  const target = file(".triad-studio/clis.json", "broken");
  assert.deepEqual(readCliConfig(home), empty);
  saveCliConfig({ onboardingCompleted: true, clis: {
    codebuddy: { linked: true, manualReady: true, customPath: "/custom", state: "ready" },
    codex: { linked: false }
  } }, home);
  saveCliConfig({ clis: { codebuddy: { linked: false } } }, home);
  const expected = { onboardingCompleted: true, clis: {
    codebuddy: { linked: false, manualReady: true, customPath: "/custom" }, codex: { linked: false }
  } };
  assert.deepEqual(JSON.parse(readFileSync(target, "utf8")), expected);
  assert.deepEqual(readCliConfig(home), expected);
  saveCliConfig({ clis: { codebuddy: { customPath: "" } } }, home);
  assert.equal(readCliConfig(home).clis.codebuddy.customPath, undefined);
});

test("discovery probes in parallel, distinguishes all four states and uses only status or credentials", async t => {
  const { home, file, cli, searchPath } = workspace(t);
  const version = 'if (process.argv[2] === "--version") console.log("1.2.3");';
  const log = file("agy-checks", "");
  cli("bin/agy", `
    import("node:fs").then(fs => fs.appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n"));
    ${version}
    else if (process.argv.slice(2).join(" ") !== "login --status") process.exit(2);
  `);
  cli("bin/claude", version + 'else console.log(JSON.stringify({loggedIn:false}))');
  cli("bin/gemini", version);
  file(".gemini/oauth_creds.json", JSON.stringify({ refresh_token: "fixture-only" }));
  cli("bin/qwen", version);
  file(".qwen/oauth_creds.json", "{}");
  cli("bin/agent", version + 'else { process.stderr.write("Authentication required"); setInterval(() => {}, 1000); }');
  cli("bin/traecli", version + 'else setInterval(() => {}, 1000)');
  cli("bin/kimi", 'setInterval(() => {}, 1000)');
  const customPath = cli("custom path/buddy", version);
  saveCliConfig({ clis: {
    codebuddy: { linked: true, customPath, manualReady: true },
    iflow: { manualReady: true }, qwen: { linked: true }
  } }, home);
  const start = Date.now();
  const statuses = await discoverClis({ home, searchPath, timeoutMs: 1100 });
  assert.ok(Date.now() - start < 2000, "slow probes must run concurrently");
  assert.equal(statuses.length, 13);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["--version", "login --status"]);
  const byId = Object.fromEntries(statuses.map(s => [s.id, s]));
  for (const id of ["agy-gemini", "agy-claude", "gemini-cli", "codebuddy"]) assert.equal(byId[id].state, "ready", id);
  for (const id of ["claude-code", "qwen", "cursor-agent"]) assert.equal(byId[id].state, "needs_login", id);
  for (const id of ["kimi", "trae"]) assert.equal(byId[id].state, "timeout", id);
  for (const id of ["iflow", "copilot", "codex", "opencode"]) assert.equal(byId[id].state, "not_installed", id);
  assert.equal(byId.codebuddy.path, customPath);
  assert.equal(byId.codebuddy.linked, true);
  assert.equal(byId.codebuddy.version, "1.2.3");
  assert.equal(byId.codebuddy.name, "WorkBuddy");
  assert.ok(!JSON.stringify(statuses).includes("fixture-only"));
});

test("Codex compares the desktop binary against all PATH versions numerically and respects customPath", async t => {
  const { home, cli } = workspace(t);
  const desktop = cli("Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
    'console.log("codex-cli 0.109.0")');
  const old = cli("first/codex", 'console.log("codex-cli 0.99.0")');
  const current = cli("second/codex", 'console.error("codex-cli 0.110.0")');
  const options = { home, searchPath: join(home, "first") };
  assert.equal((await resolveCli("codex", options)).path, desktop);
  options.searchPath += delimiter + join(home, "second");
  const winner = await resolveCli("codex", options);
  assert.equal(winner.path, current);
  assert.equal(winner.version, "codex-cli 0.110.0");
  saveCliConfig({ clis: { codex: { customPath: old } } }, home);
  assert.equal(await resolveCliPath("codex", options), old);
});

test("collectors use configured paths while preserving the legacy catalog and read-only Gemini delivery", t => {
  const { home, cli } = workspace(t);
  const agy = cli("custom/agy", `
    if (process.argv[2] === "models") console.log("gemini-demo-high  Demo (High)\\nclaude-demo-medium  Claude (Medium)");
    else console.log(JSON.stringify({route:"direct",reply:JSON.stringify(process.argv.slice(2))}));
  `);
  const codex = cli("custom/codex", 'console.log("codex-cli 0.123.0")');
  saveCliConfig({ clis: { codex: { customPath: codex }, "agy-gemini": { customPath: agy } } }, home);
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { collectModelsCatalog, orchestrateViaGemini, readConfig } from "./dist-server/collectors.js";
    const models = await collectModelsCatalog(true);
    const delivery = await orchestrateViaGemini({ cwd: process.env.HOME, summary:"", context:"", userText:"ok", delivery:"report" });
    console.log(JSON.stringify({models, args:JSON.parse(delivery.reply), config:readConfig()}));
  `], { env: { ...process.env, HOME: home, USERPROFILE: home }, windowsHide: true, encoding: "utf8" });
  const { models, args, config } = JSON.parse(output);
  assert.equal(models.codexCliVersion, "codex-cli 0.123.0");
  assert.equal(models.gemini[0].value, "gemini-demo");
  assert.equal(models.claude[0].value, "claude-demo");
  assert.ok(!("clis" in config));
  assert.ok(args.includes("plan") && !args.includes("--dangerously-skip-permissions"));
  assert.ok(!args.includes("--output-format"));
});
