import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { CLI_REGISTRY } from "../dist-server/adapters/registry.js";
import { saveCliConfig } from "../dist-server/adapters/discover.js";
import { DEFAULT_ROLES, resolveRoleBindings, pickExecutor, decideReviewerExhaustion } from "../dist-server/routing.js";
import { ClaudeCodeUsage } from "../dist-server/claudeCodeQuota.js";
import { DispatchQueue } from "../dist-server/dispatchQueue.js";
import { workspace } from "./workspace.mjs";

const defaults = ["agy-gemini", "agy-claude", "codex"];
const settings = { gemini: { model: "lead" }, claude: { model: "critic", fallbackModel: "small" },
  codex: { model: "worker", effort: "high" } };

test("legacy, single, dual and three linked CLIs resolve independently of the old channel names", () => {
  for (const links of [undefined, [], defaults]) {
    const roles = resolveRoleBindings(settings, links);
    assert.deepEqual(Object.values(roles).map(r => r.cliId), defaults);
    assert.equal(roles.reviewer.enabled, true);
    assert.equal(roles.reviewer.fallbackModel, "small");
  }
  for (const id of ["codex", "codebuddy", "agy-claude"]) {
    const single = resolveRoleBindings(settings, [{ id, linked: true }, { id: "trae", linked: false }]);
    assert.equal(single.coordinator.cliId, id);
    assert.equal(single.executor.cliId, id);
    assert.equal(single.reviewer.enabled, false);
    assert.deepEqual(single.executor.fallbackCliIds, []);
    assert.equal(single.coordinator.model, single.executor.model);
  }
  const dual = resolveRoleBindings(settings, new Set(["codex", "agy-gemini"]));
  assert.equal(dual.coordinator.cliId, "agy-gemini");
  assert.equal(dual.executor.cliId, "codex");
  assert.equal(dual.reviewer.enabled, false);
  const custom = resolveRoleBindings(settings, ["agy-claude", "codex", "codebuddy"]);
  assert.equal(custom.coordinator.cliId, "codebuddy");
  assert.equal(custom.coordinator.model, undefined);
  assert.equal(custom.reviewer.enabled, true);
  assert.deepEqual(DEFAULT_ROLES.executor.fallbackCliIds, ["agy-gemini", "claude-code"]);
});

test("quota checks consider both windows, link status, sandbox policy and a single handoff", () => {
  const links = [...defaults, "claude-code"];
  const roles = resolveRoleBindings(settings, links);
  const quota = { codex: { remainingPercent: 20, secondaryRemainingPercent: 2 } };
  const select = (opts = {}, q = quota, clis = links) => pickExecutor(roles, q, clis, { requireWrite: false, ...opts });
  assert.equal(select({}, { codex: { remainingPercent: null } }).action, "run");
  assert.equal(select({}, { codex: { remainingPercent: 2.1 } }).action, "run");
  assert.equal(select({}, { codex: { error: "No rate_limits sample found in ~/.codex/sessions" } }).action, "run");
  assert.equal(select().action, "handoff");
  assert.equal(select().cliId, "agy-gemini");
  assert.equal(select({ requireWrite: true }).action, "confirm");
  assert.equal(select({ requireWrite: true, sandboxPolicies: { codex: "workspace", "agy-gemini": "workspace" } }).action, "handoff");
  assert.equal(select({ excludeCliIds: ["agy-gemini"] }).cliId, "claude-code");
  assert.equal(select({}, { ...quota, gemini: { weeklyRemaining: 0 } }).cliId, "claude-code");
  assert.equal(select({}, quota, ["codex", { id: "agy-gemini", state: "needs_login" }]).action, "blocked");
  assert.equal(select({}, quota, []).action, "blocked");
  assert.equal(select({ alreadyHandedOff: true }).action, "blocked");
  assert.equal(select({ error: new Error("429 Too Many Requests") }, {}).action, "handoff");
  assert.equal(select({ error: "network disconnected" }, {}).action, "run");
});

test("review policy uses the correct quota source, skips or retries only on exhaustion", () => {
  const roles = resolveRoleBindings(settings, defaults);
  const quota = { claude: { effectiveRemaining: 2 } };
  assert.equal(decideReviewerExhaustion(roles, quota).action, "skip");
  roles.reviewer.onExhausted = "downgrade";
  assert.equal(decideReviewerExhaustion(roles, quota).model, "small");
  assert.equal(decideReviewerExhaustion(roles, {}, "RESOURCE_EXHAUSTED").action, "downgrade");
  assert.equal(decideReviewerExhaustion(roles, {}, "advisor unavailable").action, "run");
  roles.reviewer.onExhausted = "ask";
  assert.equal(decideReviewerExhaustion(roles, {}, { code: "rate_limit_exceeded" }).action, "ask");
  roles.reviewer.cliId = "claude-code";
  assert.equal(decideReviewerExhaustion(roles, quota).action, "run");
  roles.reviewer.enabled = false;
  assert.equal(decideReviewerExhaustion(roles, {}).action, "skip");
});

// No discovery, quota sampling, model lookup or provider call can reach the real user's CLI.
async function fixture(t, ids, quota = {}, replies = {}) {
  const home = mkdtempSync(join(tmpdir(), "studio-roles-"));
  const scripts = join(home, ".gemini/config/plugins/tri-body/scripts");
  mkdirSync(scripts, { recursive: true });
  const put = (name, text) => writeFileSync(join(scripts, name + ".mjs"), text);
  put("quota-check", "console.log(" + JSON.stringify(JSON.stringify({ gemini: {}, claude: {}, codex: {}, ...quota })) + ")");
  const calls = join(home, "calls");
  writeFileSync(calls, "");
  const clis = {};
  for (const { id } of CLI_REGISTRY) {
    const file = join(home, id);
    clis[id] = { customPath: file, linked: ids.includes(id), manualReady: true };
    if (!ids.includes(id)) continue;
    const script = `import fs from "node:fs";
      const args = process.argv.slice(2);
      const prompt = args.at(-1);
      const id = ${JSON.stringify(id)};
      if (args[0] === "--version" || args[0] === "models") { console.log("1.2.3"); process.exit(0); }
      fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({id,args,prompt})+"\\n");
      if (id === "claude-code") console.log(JSON.stringify({type:"rate_limit_event", rate_limit_info:{
        status:"allowed", unifiedWindows:{five_hour:{utilization:0.19}, seven_day:{utilization:0.94}}
      }}));
      const reply = ${JSON.stringify(replies)}[id];
      if (prompt.includes("本次只做任务分工")) {
        console.log(JSON.stringify({route:prompt.endsWith("review")?"review_then_code":"codex",
          reply:"ready",codexPrompt:"implement",claudePrompt:"audit"}));
      } else if (reply) {
        for (const line of reply) console.log(typeof line === "string" ? line : JSON.stringify(line));
      } else if (id === "agy-claude" && !args.includes("small") || id === "qwen" || id === "kimi") {
        console.log(JSON.stringify({ type:"error", message:"rate limit exceeded" }));
      } else {
        console.log(JSON.stringify({type:"tool",tool_name:"inspect"}));
        console.log(JSON.stringify({type:"result",result:id === "agy-claude"?"reviewed":"done by "+id}));
      }`;
    if (process.platform === "win32") {
      writeFileSync(file + ".mjs", script);
      writeFileSync(file + ".cmd", '@node "%~dp0' + id + '.mjs" %*');
      clis[id].customPath += ".cmd";
    } else writeFileSync(file, "#!" + process.execPath + "\n" + script, { mode: 0o700 });
  }
  saveCliConfig({ clis, onboardingCompleted: true }, home);
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise(done => server.close(done));
  const child = spawn(process.execPath, ["dist-server/index.js"], { stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, HOME: home, TRIAD_RUNTIME_DIR: join(home,".gemini/config/plugins/tri-body"), USERPROFILE: home, PORT: String(port) } });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
    rmSync(home, { recursive: true, force: true });
  });
  await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) });
  const base = "http://127.0.0.1:" + port;
  async function api(name, body, expected = 200) {
    const response = await fetch(base + "/api/" + name, body && {
      method: name === "config" ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  const taskId = "chat-" + randomUUID();
  const send = (body, expected) => api("intervene", { taskId, taskType: "event", cwd: home, ...body }, expected);
  const stream = async () => (await api("stream/event/" + taskId)).blocks;
  return { api, base, home, taskId, send, put, stream, calls: () => readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) };
}

test("review handoff, history and later prompts contain only the answer, never the AGY transport", async t => {
  const answer = "**建议**\n\n保留分段";
  const frames = [
    { event: "init", conversation_id: "demo", init: { tools: ["private-tool"] } },
    { event: "step_update", step_update: { step_type: "user_input", text_delta: "hidden" } },
    { event: "step_update", step_update: { step_type: "agent_response", text_delta: "中间内容" } },
    { event: "result", result: { status: "SUCCESS", response: answer, usage: { total_tokens: 99 } } }
  ];
  const f = await fixture(t, defaults, {}, {
    "agy-claude": frames, codex: [
      { type: "item.completed", item: { type: "reasoning", text: "internal" } },
      { type: "item.completed", item: { type: "agent_message", text: "progress" } },
      { type: "item.completed", item: { type: "agent_message", text: "已完成" } },
      { type: "turn.completed", usage: {} }
    ]
  });
  await f.send({ newChat: true, text: "review" });
  const answers = async () => (await f.stream()).filter(b => b.type === "final_markdown").map(b => b.markdown);
  assert.deepEqual(await answers(), ["ready", answer, "已完成"]);
  const execution = f.calls().find(c => c.id === "codex").prompt;
  assert.ok(execution.includes(answer));
  assert.doesNotMatch(execution, /private-tool|step_update|total_tokens/);

  // Recreate a pre-fix saved turn. Reading it must not rewrite the append-only log.
  const path = join(f.home, ".triad-studio/interventions", f.taskId + ".jsonl");
  const turn = JSON.parse(readFileSync(path, "utf8").trim().split("\n").at(-1));
  turn.replyMarkdown = frames.map(row => JSON.stringify(row)).join("\n");
  const saved = JSON.stringify(turn) + "\n";
  writeFileSync(path, saved);
  assert.deepEqual(await answers(), ["ready", answer, "已完成"]);
  assert.equal(readFileSync(path, "utf8"), saved);
  await f.send({ text: "next" });
  const next = f.calls().filter(c => c.id === "agy-gemini").at(-1).prompt;
  assert.ok(next.includes(answer));
  assert.doesNotMatch(next, /private-tool|step_update|total_tokens/);
});

test("all registered executors preserve Markdown, including blank lines and streamed whitespace", async t => {
  const parts = ["**完", "成**", "\n\n", "~~~js\n  let a = 1;\n\n  a++;\n~~~"];
  const answer = parts.join("");
  const agy = parts.map(text_delta => ({ event: "step_update", step_update: { step_type: "agent_response", text_delta } }));
  const full = [{type:"assistant", message:{content:[{type:"text",text:answer}]}}, {type:"result",result:answer}];
  const replies = {
    "agy-gemini": agy, "agy-claude": agy,
    codex: [{type:"item.completed",item:{type:"agent_message",text:answer}}, {type:"turn.completed"}],
    "claude-code": [{type:"stream_event",event:{delta:{text:"**完"}}},
      {type:"assistant",message:{type:"message",role:"assistant",content:[{type:"text",text:answer}]}}],
    "gemini-cli": [{type:"message",role:"user",content:"ignore"},
      ...parts.map(content => ({type:"message",role:"assistant",content})), {type:"result",status:"success"}],
    qwen: full, kimi: [{role:"assistant",content:[{type:"text",text:answer}]}], codebuddy: full,
    copilot: [{type:"assistant.message_delta",data:{deltaContent:"**完"}}, {type:"assistant.message",data:{content:answer}}],
    "cursor-agent": full, opencode: [{type:"text",part:{text:answer}}], trae: [{type:"result",result:answer}],
    iflow: answer.split("\n")
  };
  assert.deepEqual(Object.keys(replies).sort(), CLI_REGISTRY.map(cli => cli.id).sort());
  const f = await fixture(t, Object.keys(replies), {}, replies);
  for (const id of Object.keys(replies)) {
    const first = id === "agy-gemini";
    await f.send({ newChat: first, target: first ? "gemini" : "codex", text: "format", write: false,
      override: { executorCliId: id } });
    const block = (await f.stream()).at(-1);
    assert.equal(block.cliId, id);
    assert.equal(block.markdown, answer, id);
  }
});

test("one local Codex routes read-only and executes without the optional plugin", async t => {
  const f = await fixture(t, ["codex"]);
  await f.send({ newChat: true, text: "review" });
  const calls = f.calls();
  assert.deepEqual(calls.map(c => c.id), ["codex", "codex"]);
  assert.ok(calls[0].args.includes("read-only"));
  assert.ok(calls[1].args.includes("workspace-write"));
  const blocks = await f.stream();
  assert.ok(blocks.some(b => b.title === "已跳过顾问"));
  assert.ok(blocks.some(b => b.cliId === "codex" && b.markdown === "done by codex"));
});

test("same-turn confirmation keeps instructions, records skip and handoff, and rejects forged or duplicate resumes", async t => {
  const f = await fixture(t, [...defaults, "codebuddy"], { codex: { remainingPercent: 2 }, claude: { effectiveRemaining: 0 } });
  await f.api("config", { roles: { reviewer: { onExhausted: "ask" }, executor: { fallbackCliIds: ["codebuddy"] } } });
  const { interventionId } = await f.send({ newChat: true, text: "review" }, 409);
  assert.equal((await f.stream()).at(-1).actions.skipReviewer, true);
  await f.send({ interventionId, handoffCliId: "codebuddy" }, 409);
  await f.send({ interventionId, skipReviewer: true }, 409);
  assert.equal((await f.stream()).at(-1).actions.handoffCliId, "codebuddy");
  assert.equal(f.calls().length, 1);
  await f.send({ interventionId, handoffCliId: "agy-gemini" }, 409);
  await f.send({ interventionId, handoffCliId: "codebuddy", text: "replacement" });
  await f.send({ interventionId, handoffCliId: "codebuddy" }, 409);
  assert.deepEqual(f.calls().map(c => c.id), ["agy-gemini", "codebuddy"]);
  assert.equal(f.calls()[1].prompt, "implement");
  const blocks = await f.stream();
  assert.equal(blocks.filter(b => b.type === "user_message").length, 1);
  assert.ok(blocks.some(b => b.title === "执行接力" && /Codex → WorkBuddy/.test(b.message)));
  assert.ok(blocks.some(b => b.title === "已跳过顾问"));
  assert.ok(blocks.some(b => b.title === "工具调用" && b.text === "inspect"));
  assert.equal(blocks.at(-1).markdown, "done by codebuddy");
});

test("an obsolete confirmation cannot run with changed permissions or a removed link", async t => {
  const f = await fixture(t, ["codebuddy", "codex"], { codex: { remainingPercent: 0 } });
  await f.api("config", { roles: { executor: { fallbackCliIds: ["codebuddy"] } } });
  const { interventionId } = await f.send({ newChat: true, text: "run" }, 409);
  const confirm = { interventionId, handoffCliId: "codebuddy" };
  saveCliConfig({ clis: { codebuddy: { linked: false } } }, f.home);
  await f.send(confirm, 409);
  saveCliConfig({ clis: { codebuddy: { linked: true } } }, f.home);
  await f.api("config", { permissions: { codexReadOnly: true } });
  const stale = await f.send(confirm, 500);
  assert.match(stale.error, /权限已更改/);
  assert.deepEqual(f.calls().map(c => c.id), ["codebuddy"]);
});

test("review CLI limit can downgrade once and feed a read-only result to a different executor", async t => {
  const f = await fixture(t, ["agy-gemini", "agy-claude", "codebuddy"]);
  await f.api("config", { roles: { reviewer: { onExhausted: "ask", fallbackModel: "small" } } });
  const { interventionId } = await f.send({ newChat: true, text: "review" }, 409);
  await f.send({ interventionId, downgradeReviewer: true });
  const calls = f.calls();
  assert.deepEqual(calls.map(c => c.id), ["agy-gemini", "agy-claude", "agy-claude", "codebuddy"]);
  assert.ok(calls.slice(1, 3).every(c => c.args.includes("plan")));
  assert.match(calls.at(-1).prompt, /reviewed/);
  assert.ok((await f.stream()).some(b => b.title === "顾问降级" && b.message.includes("small")));
});

test("a second runtime quota failure cannot continue down the fallback list", async t => {
  const f = await fixture(t, ["codebuddy", "qwen", "kimi"]);
  await f.api("config", { roles: { coordinator: { cliId: "codebuddy" }, executor: { cliId: "qwen", fallbackCliIds: ["kimi", "codebuddy"] } } });
  const { interventionId } = await f.send({ newChat: true, text: "run" }, 409);
  await f.send({ interventionId, handoffCliId: "kimi" }, 409);
  assert.deepEqual(f.calls().map(c => c.id), ["codebuddy", "qwen", "kimi"]);
  assert.match((await f.stream()).at(-1).message, /已接力一次/);
});

test("background Codex failure preserves read-only permission on automatic handoff", async t => {
  const f = await fixture(t, ["codebuddy", "codex"]);
  f.put("codex-dispatch", `
    import fs from "node:fs";
    const dir = process.env.HOME + "/.triad-studio/jobs/bg";
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(dir+"/meta.json",JSON.stringify({ id:"bg", status:"failed", cwd:process.env.HOME,
      studioTurnId: process.env.TRIAD_STUDIO_TURN, error:"usage limit reached", startedAt:new Date().toISOString() }));
    console.log("Job ID: bg");
  `);
  await f.api("config", { permissions: { codexReadOnly: true }, roles: { executor: { fallbackCliIds: ["codebuddy"] } } });
  await f.send({ newChat: true, text: "run" });
  for (let i = 0; i < 100 && !(await f.stream()).some(b => b.markdown === "done by codebuddy"); i++) await delay(40);
  assert.equal(f.calls().length, 2);
  assert.ok(f.calls().at(-1).args.includes("plan"));
  assert.equal((await f.api("snapshot")).ledger[0].status, "completed");
});

test("structured orders honor the selected CLI and keep review-only requests read-only", async t => {
  const f = await fixture(t, ["codebuddy", "codex"]);
  const body = { cwd: f.home, summary: "order", prompt: "inspect" };
  await f.api("config", { roles: { reviewer: { enabled: true, cliId: "codex" }, executor: { cliId: "codebuddy" } } });
  await f.api("dispatch/codex", { ...body, priority: "invalid" }, 400);
  await f.api("dispatch/codex", { ...body, priority: "high", write: false });
  await f.api("consult/claude", body);
  const calls = f.calls();
  assert.deepEqual(calls.map(c => c.id), ["codebuddy", "codex"]);
  assert.ok(calls[0].args.includes("plan"));
  assert.ok(calls[1].args.includes("read-only"));
});

test("Claude Code reports each window separately, rejects invalid utilization and expires stale samples", () => {
  const usage = new ClaudeCodeUsage();
  const now = Date.now();
  const event = info => usage.observe({type:"rate_limit_event",rate_limit_info:info}, now);
  event({rateLimitType:"five_hour", status:"allowed", utilization:0.4, resetsAt:Math.floor(now/1000)+10});
  event({rateLimitType:"seven_day", utilization:1.5});
  assert.equal(usage.snapshot(now).fiveHourRemaining, 60);
  assert.equal(usage.snapshot(now).weeklyRemaining, null);
  event({rateLimitType:"seven_day", status:"rejected"});
  assert.equal(usage.snapshot(now).weeklyRemaining, 0);
  assert.equal(usage.snapshot(now+11000).fiveHourRemaining, null);
  assert.equal(usage.snapshot(now+31*60000).ok, false);
});

test("Claude Code uses native arguments and quota even when Antigravity Claude is exhausted", async t => {
  const f = await fixture(t, [...defaults, "claude-code"], {
    claude:{weeklyRemaining:0, effectiveRemaining:0, guardState:"blocked"}
  });
  await f.api("config", {claudeCode:{model:"opus",effort:"high",readOnly:true}, roles:{
    executor:{cliId:"claude-code", thresholdPercent:6, fallbackCliIds:["codex"]}
  }});
  assert.equal((await f.api("snapshot")).quota.claudeCode.ok, false);
  await f.send({newChat:true, text:"build"});
  const first = f.calls()[1];
  assert.equal(first.id, "claude-code");
  for (const arg of ["opus","high","plan","stream-json","--verbose"]) assert.ok(first.args.includes(arg),arg);
  const {quota} = await f.api("snapshot");
  assert.equal(quota.claude.weeklyRemaining, 0);
  assert.equal(quota.claudeCode.fiveHourRemaining, 81);
  assert.equal(quota.claudeCode.weeklyRemaining, 6);
  await f.send({text:"another"});
  assert.equal(f.calls().at(-1).id, "codex");
  assert.ok(f.calls().at(-1).args.includes("read-only"));
  await f.api("config", {roles:{executor:{thresholdPercent:5}}});
  await f.send({text:"quick",override:{executorCliId:"claude-code", model:"sonnet",effort:"medium"}});
  assert.equal(f.calls().at(-1).id,"claude-code");
  assert.ok(f.calls().at(-1).args.includes("sonnet"));
  await f.send({text:"bad",override:{executorCliId:"claude-code", model:"claude-opus-5-5"}},400);
  await f.api("config",{roles:{reviewer:{cliId:"claude-code",enabled:true,thresholdPercent:6},
    executor:{cliId:"codex",fallbackCliIds:["claude-code"]}}});
  const count = f.calls().length;
  await f.send({text:"review", write:false});
  assert.deepEqual(f.calls().slice(count).map(c => c.id), ["agy-gemini","codex"]);
  rmSync(join(f.home,".gemini/config/plugins/tri-body/scripts/quota-check.mjs"));
  assert.equal((await f.api("snapshot")).quota.claudeCode.weeklyRemaining, 6);
  for (const linked of [false,true]) {
    const response = await fetch(f.base+"/api/clis/claude-code/link", {method:"PUT",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({linked})});
    assert.equal(response.status,200);
    const native = (await f.api("snapshot")).quota.claudeCode;
    if (linked) assert.equal(native.ok,false);
    else assert.equal(native,undefined);
  }
});

test("quota thresholds are independent, include equality and ignore invalid updates", async t => {
  const f = await fixture(t, [...defaults, "codebuddy"], {
    gemini: {fiveHourRemaining: 10}, claude: {effectiveRemaining: 20},
    codex: {remainingPercent: 88, secondaryRemainingPercent: 12}
  });
  await f.api("config", {roles: {
    reviewer: {enabled: true, reviewMode: "always", thresholdPercent: 19, onExhausted: "downgrade", fallbackModel: "small"},
    executor: {thresholdPercent: 12, fallbackCliIds: ["agy-gemini", "codebuddy"]}
  }});
  await f.api("config", {roles: {reviewer: {thresholdPercent: -1}, executor: {thresholdPercent: 101}}});
  const {roles} = (await f.api("snapshot")).config;
  assert.equal(roles.reviewer.thresholdPercent, 19);
  assert.equal(roles.executor.thresholdPercent, 12);
  await f.send({newChat: true, write: false, text: "code"});
  assert.deepEqual(f.calls().map(c => c.id), ["agy-gemini", "agy-claude", "agy-claude", "codebuddy"]);
  assert.ok(f.calls()[2].args.includes("small"));
  assert.ok(f.calls()[3].args.includes("plan"));
  await f.api("config", {roles: {
    reviewer: {thresholdPercent: 20, onExhausted: "skip"}, executor: {thresholdPercent: 11}
  }});
  await f.send({write: false, text: "code again"});
  assert.deepEqual(f.calls().slice(4).map(c => c.id), ["agy-gemini", "codex"]);
});

test("a missing primary CLI hands off to the next ready executor without granting writes", async t => {
  const f = await fixture(t, [...defaults, "codebuddy"]);
  await f.api("config", {roles: {executor: {fallbackCliIds: ["codebuddy"]}}});
  rmSync(join(f.home, process.platform === "win32" ? "codex.cmd" : "codex"));
  await f.send({newChat:true, write:false, text:"inspect"});
  assert.deepEqual(f.calls().map(c => c.id), ["agy-gemini", "codebuddy"]);
  assert.ok(f.calls()[1].args.includes("plan"));
});

test("directory selection cannot silently target the server and a blank consultation is isolated", async t => {
  const f = await fixture(t, ["codebuddy", "codex"]);
  const body = {summary: "test", prompt: "read workspace"};
  await f.api("config", {roles: {reviewer: {enabled: true, cliId: "codex"}}});
  for (const cwd of ["", ".", "missing", join(f.home, "missing")]) {
    await f.api("dispatch/codex", {...body, cwd, write: true}, 400);
  }
  assert.equal(f.calls().length, 0);
  await f.api("consult/claude", body);
  assert.equal((await f.api("snapshot")).ledger[0].cwd, join(f.home, "Documents", "Triad Studio", "Consultations"));
  assert.ok(f.calls()[0].args.includes("read-only"));
});

test("HTTP preserves split UTF-8 bytes and limits request bytes rather than character counts", async t => {
  const f = await fixture(t, ["codex"]);
  const prompt = "中🌊文";
  const data = Buffer.from(JSON.stringify({summary:"split", cwd:f.home, prompt}));
  const split = data.indexOf(prompt) + 1;
  const req = request(f.base + "/api/dispatch/codex", {method:"POST", headers:{"Content-Type":"application/json"}});
  const response = once(req, "response");
  req.write(data.subarray(0, split));
  await delay(55);
  req.end(data.subarray(split));
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 200);
  assert.equal(f.calls()[0].prompt, prompt);
  await f.api("dispatch/codex", {summary:"large", cwd:f.home, prompt:"中".repeat(90000)}, 413);
  assert.equal(f.calls().length, 1);
});

test("the 121st conversation is still searchable and counted in the right project", async t => {
  const f = await fixture(t, ["codex"]);
  const dir = join(f.home, ".triad-studio", "chats");
  mkdirSync(dir, {recursive:true});
  for (let i=0; i<121; i++) {
    const id = "chat-" + randomUUID();
    const timestamp = new Date(1750000000000+i*1000).toISOString();
    writeFileSync(join(dir, id+".json"), JSON.stringify({id, cwd:f.home, summary:"entry-"+i,
      timestamp, updated:timestamp, model:"test", status:"completed"}));
  }
  const {ledger, projects} = await f.api("snapshot");
  assert.equal(ledger.length, 121);
  assert.equal(ledger.at(-1).summary, "entry-0");
  assert.equal(projects[0].counts.total, 121);
});

function seedWorker(f, status) {
  const id = "task-live";
  const dir = join(f.home, ".triad-studio", "jobs", id);
  mkdirSync(dir, {recursive:true});
  const file = join(dir, "meta.json");
  const meta = {id, cwd:f.home, status, summary:"work", startedAt:new Date().toISOString(),
    args:["exec","--sandbox","read-only"]};
  writeFileSync(file,JSON.stringify(meta));
  writeFileSync(join(dir,"codex.log"), "model: fixture\nsession id: "+randomUUID()+"\nuser\ncheck\n");
  writeFileSync(join(dir,"output.txt"), "original");
  const send = (text, target, async) => f.api("intervene", {
    taskType:"codex-job", taskId:id, target, text, respondAsync:async
  }, async ? 202 : 200);
  return {id, file, dir, send, read:()=>JSON.parse(readFileSync(file,"utf8"))};
}

test("a successful resume needs a fresh report, never a previous turn's answer", async t => {
  const f = await fixture(t, ["codex"]);
  const job = seedWorker(f,"completed");
  f.put("codex-exec-shim","process.exit(0)");
  // A reader already holding the previous version must never see a
  // truncated file or a different turn partway through its read.
  const before = openSync(job.file, "r");
  t.after(() => closeSync(before));
  await job.send("continue","codex",false);
  for(let i=0; i<100 && job.read().status === "running"; i++) await delay(30);
  assert.equal(job.read().status,"failed");
  assert.equal(JSON.parse(readFileSync(before, "utf8")).status, "completed");
  const stream = await f.api("stream/codex-job/"+job.id);
  assert.equal(stream.blocks.filter(b=>b.markdown==="original").length,1);
  f.put("codex-exec-shim",'import fs from "node:fs";fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],"fresh")');
  await job.send("try again","codex",false);
  for(let i=0; i<100 && job.read().status === "running"; i++) await delay(30);
  assert.equal(job.read().status,"completed");
  assert.equal(readFileSync(join(job.dir,"output.txt"),"utf8"),"fresh");
  assert.equal((await f.api("snapshot")).ledger.find(e => e.id === job.id).failedExecutionRounds, 1);
});

test("stop invalidates a routing decision and its queued edits, while accepting a new turn", async t => {
  const f = await fixture(t, defaults);
  const job = seedWorker(f,"starting");
  f.put("codex-exec-shim",'import fs from "node:fs";fs.appendFileSync("launched","x");fs.writeFileSync(process.argv[process.argv.indexOf("-o")+1],"new")');
  const bin = join(f.home,process.platform === "win32" ? "agy-gemini.mjs" : "agy-gemini");
  writeFileSync(bin, readFileSync(bin,"utf8").replace("if (prompt.includes", `
    const deadline=Date.now()+5000;
    while(!fs.existsSync("release") && Date.now()<deadline) await new Promise(r=>setTimeout(r,15));
    if (prompt.includes`));
  await job.send("edit", "gemini", true);
  for(let i=0;i<120 && !f.calls().length;i++) await delay(25);
  assert.equal(f.calls()[0].id,"agy-gemini");
  const before = job.read();
  await f.api("jobs/"+job.id+"/cancel", {runToken:"previous-generation"}, 409);
  assert.deepEqual(job.read(), before);
  await job.send("edit queued", "codex", true);
  await f.api("jobs/"+job.id+"/cancel",{});
  writeFileSync(join(f.home,"release"),"go");
  for(let i=0;i<100 && (await f.api("snapshot")).activeRuns.length;i++) await delay(30);
  assert.equal(job.read().status,"cancelled");
  assert.equal(existsSync(join(f.home,"launched")),false);
  await job.send("new", "codex", false);
  for(let i=0; i<100 && job.read().status === "running"; i++) await delay(30);
  assert.equal(job.read().status,"completed");
  assert.equal(readFileSync(join(f.home,"launched"),"utf8"),"x");
});

test("late stop never rewrites a completed or failed job", async t => {
  const f = await fixture(t, ["codex"]);
  for (const status of ["completed", "failed"]) {
    const id = "task-" + status;
    const dir = join(f.home, ".triad-studio", "jobs", id);
    mkdirSync(dir, {recursive:true});
    const meta = {id, status, finishedAt:new Date().toISOString(), cwd:f.home, phase:"done"};
    const file = join(dir,"meta.json");
    writeFileSync(file, JSON.stringify(meta));
    await f.api("jobs/" + id + "/cancel", {});
    assert.deepEqual(JSON.parse(readFileSync(file,"utf8")), meta);
  }
});

test("settings persist role assignments and render all three slots with CLI logos after reload", async t => {
  const f = await fixture(t, [...defaults, "codebuddy"], { codex: { remainingPercent: 1 } });
  await f.api("config", { roles: { reviewer: { onExhausted: "ask" } } });
  await f.send({ newChat: true, text: "review" }, 409);
  const { page, close, load } = await workspace();
  t.after(close);
  await page.route("**/api/**", async route => {
    const { pathname, search } = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ headers: { ...route.request().headers(), origin: new URL(f.base).origin }, url: f.base + pathname + search }) });
  });
  const node = role => page.locator('.sp-model-node[data-role="' + role + '"]');
  const select = async (name, option) => {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  page.setDefaultTimeout(10000);
  await load();
  await page.getByRole("button", { name: "降级重试" }).waitFor();
  await page.getByRole("button", { name: "跳过顾问直接执行" }).click();
  await page.getByRole("button", { name: /切换备用 CLI 执行/ }).click();
  await page.getByText("done by agy-gemini", { exact: true }).waitFor();
  assert.equal(await page.locator(".cs-user-bubble").count(), 1);
  await node("executor").waitFor();
  assert.deepEqual(await page.locator(".sp-model-node .agent-icon").evaluateAll(els => els.map(e => e.dataset.agent)),
    ["claude", "gemini", "codex"]);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("group", { name: "角色分工" }).waitFor();
  const slot = page.locator('[data-slot="coordinator"]');
  const workBuddy = page.locator('.sp-cli-chip[data-id="codebuddy"]');
  await workBuddy.locator(".sp-drag-grip").waitFor();
  assert.equal(await page.locator(".sp-role-slot .sp-drag-grip").count(), 3);
  assert.equal(await page.locator('.sp-cli-chip[data-assignable="false"] .sp-drag-grip').count(), 0);
  assert.doesNotMatch(await page.locator(".sp-role-board").innerText(), /拖入 CLI/);
  const swap = page.getByRole("button", {name:"交换顾问和统筹的 CLI"});
  await swap.click();
  const assignment = () => page.locator(".sp-slot-name").allTextContents();
  assert.deepEqual(await assignment(), ["Gemini", "Claude AGY", "Codex"]);
  await slot.dragTo(page.locator('[data-slot="reviewer"]'));
  assert.deepEqual(await assignment(), ["Claude AGY", "Gemini", "Codex"]);
  assert.equal(await page.locator(".sp-slot-grid .sp-drop-mark").count(), 0);
  await workBuddy.dragTo(slot);
  await slot.getByText("WorkBuddy").waitFor();
  await page.getByRole("button",{name:"直接执行",exact:true}).click();
  assert.equal(await page.locator('[data-slot="reviewer"] .sp-drag-grip').count(), 0);
  assert.ok(await page.locator(".sp-slot-swap").first().isDisabled());
  await page.getByRole("tab",{name:"额度与备用"}).click();
  await select("达到阈值后", "降级重试");
  await page.getByRole("button",{name:"移除 Gemini",exact:true}).click();
  await page.getByRole("button",{name:"移除 Claude",exact:true}).click();
  await select("备用接力 CLI", "WorkBuddy");
  await page.getByRole("slider",{name:"执行额度阈值"}).press("ArrowRight");
  await page.getByRole("button", { name: "保存设置" }).click();
  await page.locator("dialog[open]").waitFor({ state: "detached" });
  await page.reload();
  await node("coordinator").waitFor();
  const { roles } = await f.api("config");
  assert.equal(roles.coordinator.cliId, "codebuddy");
  assert.equal(roles.reviewer.enabled, false);
  assert.equal(roles.reviewer.onExhausted, "downgrade");
  assert.deepEqual(roles.executor.fallbackCliIds, ["codebuddy"]);
  assert.equal(roles.executor.thresholdPercent,3);
  assert.equal(await node("coordinator").innerText(), "WorkBuddy");
  assert.equal(await node("coordinator").locator(".agent-icon").getAttribute("data-agent"), "codebuddy");
  assert.equal(await node("reviewer").getAttribute("data-state"), "idle");
  assert.equal(await node("reviewer").getAttribute("data-muted"), "true");
  assert.equal(await page.locator(".sp-quota-ring-btn").count(), 3);
  assert.match(await page.locator(".sp-quota-ring-btn").nth(1).getAttribute("data-tip"), /Claude AGY/);
});

test("priority orders waiting launches and releases the queue on spawn or failure", async () => {
  const queue = new DispatchQueue();
  const order = [];
  let started, finish;
  const running = queue.submit("normal", release => {
    order.push("running");
    started = release;
    return new Promise(resolve => { finish = resolve; });
  });
  const enqueue = (priority, name) => queue.submit(priority, async () => {
    order.push(name);
    if (name === "broken") throw new Error("no process");
    return name;
  });
  const first = enqueue("normal", "A");
  const broken = assert.rejects(enqueue("high", "broken"), /no process/);
  const second = enqueue("normal", "B");
  const high = enqueue("high", "C");
  assert.deepEqual(order, ["running"]);
  started();
  await Promise.all([first, second, broken, high]);
  assert.deepEqual(order, ["running", "broken", "C", "A", "B"]);
  finish("done");
  assert.equal(await running, "done");
});
