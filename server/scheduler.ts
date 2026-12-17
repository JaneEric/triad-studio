import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CLI_REGISTRY } from "./adapters/registry.js";
import { updateChat } from "./chats.js";
import { displayConfig, runRoleAdapter, saveIntervention, TRI_BODY_DIR } from "./collectors.js";
import { readCliConfig } from "./configStore.js";
import { expandHome } from "./platform.js";
import { isQuotaError, slotFor } from "./routing.js";
import type { InterventionRecord, Schedule, ScheduleSpec } from "./types.js";

export class ScheduleError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function invalidCron(): never {
  throw new ScheduleError("请填写有效的五字段 Cron 表达式");
}

function cronField(field: string, min: number, max: number, names: string[] = []) {
  const values = new Set<number>();
  const number = (text: string) => {
    const n = /^\d+$/.test(text) ? Number(text) : names.indexOf(text.toUpperCase()) + min;
    if (n < min || n > max) invalidCron();
    return n;
  };
  for (const item of field.split(",")) {
    const match = /^(\*|[a-zA-Z0-9]+)(?:-([a-zA-Z0-9]+))?(?:\/(\d+))?$/.exec(item);
    if (!match) invalidCron();
    const [, start, end, stepText] = match;
    const step = Number(stepText ?? 1);
    if (!Number.isSafeInteger(step) || step < 1 || (start === "*" && end)) invalidCron();
    const from = start === "*" ? min : number(start);
    const to = end ? number(end) : start === "*" || stepText ? max : from;
    if (to < from) invalidCron();
    for (let i = from; i <= to; i += step) values.add(i);
  }
  return values;
}

// Local wall clock. Advance by elapsed minutes on matching days to handle DST.
export function nextCron(cron: string, after: number): number {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5 || cron.length > 160) invalidCron();
  const minutes = cronField(fields[0], 0, 59);
  const hours = cronField(fields[1], 0, 23);
  const days = cronField(fields[2], 1, 31);
  const months = cronField(fields[3], 1, 12, "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" "));
  const weekdays = cronField(fields[4], 0, 7, "SUN MON TUE WED THU FRI SAT".split(" "));
  const eitherDay = !fields[2].startsWith("*") && !fields[4].startsWith("*");
  const date = new Date((Math.floor(after / 60000) + 1) * 60000);
  const limit = date.getFullYear() + 8; // includes the longest gap between leap days
  while (date.getFullYear() <= limit) {
    const dom = days.has(date.getDate());
    const dow = weekdays.has(date.getDay()) || (date.getDay() === 0 && weekdays.has(7));
    if (!months.has(date.getMonth() + 1) || !(eitherDay ? dom || dow : dom && dow)) {
      date.setHours(24, 0, 0, 0);
      continue;
    }
    if (hours.has(date.getHours()) && minutes.has(date.getMinutes())) return date.getTime();
    date.setTime(date.getTime() + 60000);
  }
  return invalidCron();
}

function nextTime(spec: ScheduleSpec, now: number) {
  return new Date(spec.cron ? nextCron(spec.cron, now) : now + spec.intervalMinutes! * 60000).toISOString();
}

// Preserve interval phase across timer jitter and skip elapsed slots in O(1).
function advance(task: Schedule, now: number) {
  const due = Date.parse(task.nextRunAt);
  if (due > now) return task.nextRunAt;
  if (task.cron) return nextTime(task, now);
  const period = task.intervalMinutes! * 60000;
  return new Date(due + (Math.floor((now - due) / period) + 1) * period).toISOString();
}

function invalid(): never { throw new ScheduleError("请检查任务名称、执行 CLI、目录、提示词和周期"); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function specFrom(input: Record<string, unknown>): ScheduleSpec {
  const { name, cliId, cwd, prompt, cron, intervalMinutes, write = false, enabled = true } = input;
  if (typeof name !== "string" || !name.trim() || name.length > 100 ||
      typeof cliId !== "string" || !CLI_REGISTRY.some(cli => cli.id === cliId) ||
      typeof cwd !== "string" || cwd.includes("\0") || !path.isAbsolute(expandHome(cwd.trim())) ||
      typeof prompt !== "string" || !prompt.trim() || prompt.length > 64000 || prompt.includes("\0") ||
      typeof write !== "boolean" || typeof enabled !== "boolean") invalid();
  const spec = { name: name.trim(), cliId, cwd: path.resolve(expandHome(cwd.trim())), prompt: prompt.trim(), write, enabled };
  if (typeof cron === "string" && cron.trim() && intervalMinutes === undefined) return { ...spec, cron: cron.trim() };
  if (cron !== undefined || typeof intervalMinutes !== "number" || !Number.isSafeInteger(intervalMinutes) ||
      intervalMinutes < 1 || intervalMinutes > 5256000) invalid();
  return { ...spec, intervalMinutes };
}

function storedSchedule(value: unknown, now: number): Schedule {
  const raw = object(value);
  const spec = specFrom(raw);
  if (spec.cron) nextCron(spec.cron, now);
  const { id, status, consecutiveFailures, nextRunAt, lastRunAt, lastTaskId, lastError } = raw;
  if (typeof raw.enabled !== "boolean" || typeof raw.write !== "boolean" ||
      typeof id !== "string" || !/^[\w-]{1,80}$/.test(id) ||
      typeof nextRunAt !== "string" || !Number.isFinite(Date.parse(nextRunAt)) ||
      typeof consecutiveFailures !== "number" || !Number.isSafeInteger(consecutiveFailures) || consecutiveFailures < 0 ||
      (status !== "idle" && status !== "running" && status !== "missed" && status !== "completed" && status !== "failed") ||
      (lastRunAt !== undefined && (typeof lastRunAt !== "string" || !Number.isFinite(Date.parse(lastRunAt)))) ||
      (lastTaskId !== undefined && typeof lastTaskId !== "string") ||
      (lastError !== undefined && typeof lastError !== "string")) invalid();
  return { ...spec, id, status, consecutiveFailures, nextRunAt, lastRunAt, lastTaskId, lastError };
}

function load(file: string, now: number): Schedule[] {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(data)) invalid();
    const tasks = data.map(value => storedSchedule(value, now));
    if (new Set(tasks.map(task => task.id)).size !== tasks.length) invalid();
    return tasks;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    if (!(error instanceof SyntaxError || error instanceof ScheduleError)) throw error;
    let stamp = Date.now();
    while (fs.existsSync(file + ".corrupt." + stamp)) stamp++;
    fs.renameSync(file, file + ".corrupt." + stamp);
    return [];
  }
}

// Use the selected adapter directly. A scheduled prompt must never be routed
// to a different CLI or inherit interactive auto-approval.
async function execute(task: Schedule, timeoutMs: number): Promise<string | undefined> {
  const config = displayConfig();
  const slot = slotFor(config, task.cliId, config.resolvedRoles.executor);
  const record: InterventionRecord = {
    id: randomUUID(), ts: task.lastRunAt!, ownerPid: process.pid, status: "running",
    target: "codex", routedTo: "codex", text: task.prompt, readOnly: !task.write,
    bindings: { ...config.resolvedRoles, executor: { ...slot, fallbackCliIds: [] } }
  };
  // Seed the ledger title from the schedule name so automatic titling never
  // passes the prompt to a second CLI. The transcript keeps the actual prompt.
  const taskId = task.lastTaskId!;
  updateChat(taskId, { ...record, text: task.name }, { cwd: task.cwd, model: slot.model || task.cliId });
  saveIntervention(taskId, record);
  try {
    const { clis } = readCliConfig();
    const linked = Object.values(clis).some(cli => cli.linked);
    const legacy = !linked && ["codex", "agy-claude", "agy-gemini"].includes(task.cliId);
    if (!(clis[task.cliId]?.linked ?? legacy)) {
      record.error = "CLI_UNLINKED";
    } else if (task.write && ((task.cliId === "codex" && config.permissions.codexReadOnly) ||
        (task.cliId === "claude-code" && config.claudeCode.readOnly))) {
      record.error = "READ_ONLY";
    } else {
      const result = await runRoleAdapter({ slot, cwd: task.cwd, prompt: task.prompt,
        write: task.write, autoApprove: false, timeoutMs, turnId: record.id });
      record.executionOutput = result.output;
      if (!result.ok) {
        record.error = result.error === "CLI 执行超时" ? "TIMEOUT" :
          result.error === "请先在终端完成 CLI 登录" ? "AUTH_REQUIRED" :
          isQuotaError(result.error) ? "QUOTA_EXHAUSTED" : "EXIT_ERROR";
      }
    }
  } catch { record.error = "EXECUTION_ERROR"; }
  record.status = record.error ? "failed" : "completed";
  record.resultTs = new Date().toISOString();
  if (record.error && task.consecutiveFailures === 2) {
    record.notices = [{ agent: "codex", cliId: task.cliId, ts: record.resultTs,
      title: "定时任务", message: "连续失败 3 次，任务已自动暂停。" }];
  }
  saveIntervention(taskId, record);
  return record.error;
}

interface SchedulerOptions {
  file?: string;
  now?: () => number;
  concurrency?: number;
  timeoutMs?: number;
  execute?: typeof execute;
}

export class Scheduler {
  private tasks: Schedule[];
  private file: string;
  private now: () => number;
  private concurrency: number;
  private timeoutMs: number;
  private execute: typeof execute;

  constructor(options: SchedulerOptions = {}) {
    this.file = options.file ?? path.join(TRI_BODY_DIR, "schedules.json");
    this.now = options.now ?? Date.now;
    this.concurrency = options.concurrency ?? 2;
    this.timeoutMs = options.timeoutMs ?? 600000;
    this.execute = options.execute ?? execute;
    const now = this.now();
    this.tasks = load(this.file, now);
    const recovered = this.tasks.map(task => {
      if (task.status === "running") task = this.finished(task, "INTERRUPTED");
      if (task.enabled && task.status !== "missed" && Date.parse(task.nextRunAt) <= now) {
        return { ...task, status: "missed" as const };
      }
      return task;
    });
    if (recovered.some((task, i) => task !== this.tasks[i])) this.commit(recovered);
  }

  private commit(tasks: Schedule[]) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = this.file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temp, JSON.stringify(tasks, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      fs.renameSync(temp, this.file);
      this.tasks = tasks;
    } finally { fs.rmSync(temp, { force: true }); }
  }

  list() { return this.tasks.map(task => ({ ...task })); }

  private available(id: string) {
    const task = this.tasks.find(t => t.id === id);
    if (!task) throw new ScheduleError("任务不存在", 404);
    if (task.status === "running") throw new ScheduleError("任务运行中，请稍后重试", 409);
    return task;
  }

  private replace(task: Schedule) {
    this.commit(this.tasks.map(t => t.id === task.id ? task : t));
    return { ...task };
  }

  save(value: unknown, id?: string) {
    const old = id ? this.available(id) : undefined;
    const patch = object(value);
    const fields = ["name", "cliId", "prompt", "cwd", "write", "enabled", "cron", "intervalMinutes", "confirmWrite", "ignoreMissed"];
    if (!Object.keys(patch).length || Object.keys(patch).some(key => !fields.includes(key))) invalid();
    const merged = { ...old, ...patch };
    if ("cron" in patch && !("intervalMinutes" in patch)) delete merged.intervalMinutes;
    if ("intervalMinutes" in patch && !("cron" in patch)) delete merged.cron;
    const spec = specFrom(merged);
    const changed = !old || old.cwd !== spec.cwd || old.cliId !== spec.cliId || old.prompt !== spec.prompt;
    const rescheduled = spec.cron !== old?.cron || spec.intervalMinutes !== old?.intervalMinutes;
    if (spec.write && (changed || rescheduled || !old?.write) && patch.confirmWrite !== true) {
      throw new ScheduleError("请明确确认读写授权");
    }
    if ((changed || spec.enabled && !old?.enabled) && !fs.statSync(spec.cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new ScheduleError("目录不存在");
    }
    const now = this.now();
    if (!old) {
      const task: Schedule = { ...spec, id: randomUUID(), status: "idle", consecutiveFailures: 0, nextRunAt: nextTime(spec, now) };
      this.commit([...this.tasks, task]);
      return { ...task };
    }
    const resume = spec.enabled && !old.enabled;
    const reset = resume || patch.ignoreMissed === true || rescheduled;
    return this.replace({ ...old, cron: undefined, intervalMinutes: undefined, ...spec,
      ...(reset && { nextRunAt: nextTime(spec, now), status: "idle" as const }),
      ...(resume && { consecutiveFailures: 0, lastError: undefined }) });
  }

  remove(id: string) {
    this.available(id);
    this.commit(this.tasks.filter(task => task.id !== id));
  }

  private finished(task: Schedule, error?: string): Schedule {
    const consecutiveFailures = error ? task.consecutiveFailures + 1 : 0;
    return { ...task, consecutiveFailures, enabled: task.enabled && consecutiveFailures < 3,
      status: error ? "failed" : "completed", lastError: error };
  }

  private get full() { return this.tasks.filter(t => t.status === "running").length >= this.concurrency; }

  run(id: string) {
    const task = this.available(id);
    if (this.full) throw new ScheduleError("已达并发上限，请稍后重试", 409);
    const now = this.now();
    // Reserve the slot and advance the trigger durably before launching anything.
    const running = this.replace({ ...task, status: "running", lastError: undefined,
      lastRunAt: new Date(now).toISOString(), lastTaskId: "chat-" + randomUUID(),
      nextRunAt: advance(task, now) });
    const done = this.complete(running);
    return { schedule: running, done };
  }

  private async complete(task: Schedule) {
    let error: string | undefined;
    try { error = await this.execute(task, this.timeoutMs); }
    catch { error = "EXECUTION_ERROR"; }
    const result = this.finished(task, error);
    // Coalesce periods elapsed during long runs instead of starting back-to-back.
    result.nextRunAt = advance(result, this.now());
    return this.replace(result);
  }

  tick() {
    const due = this.tasks.filter(t => t.enabled && t.status !== "running" && t.status !== "missed" &&
      Date.parse(t.nextRunAt) <= this.now()).sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt));
    for (const task of due) {
      if (this.full) break;
      this.run(task.id).done.catch(() => console.error("Unable to persist schedule result"));
    }
  }
}
