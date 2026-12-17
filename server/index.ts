import { claudeCodeUsage } from "./claudeCodeQuota.js";
import { discoverClis, readCliConfig, saveCliConfig } from "./adapters/discover.js";
import { CLI_REGISTRY } from "./adapters/registry.js";
import { Scheduler, ScheduleError } from "./scheduler.js";
import { buildDiagnostics, recentErrors } from "./diagnostics.js";
import { scanExtensions } from "./extensions.js";
import { expandHome } from "./platform.js";
import { recoverDeliveries } from "./delivery.js";
import { enqueueTurn, validateTurnOverride } from "./turns.js";
import { consultationFolder, chatId, chooseProjectFolder, projectFolder, readChat } from "./chats.js";
import { canDictate, transcribe } from "./dictation.js";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

import {
  CODEX_JOBS_DIR,
  TRI_BODY_DIR,
  INTERVENTIONS_DIR,
  addCustomProject,
  cancelCodexTask,
  chatLedgerEntry,
  collectModelsCatalog,
  collectSnapshot as collectStudioSnapshot,
  displayConfig,
  conversationTarget,
  readConfig,
  readCustomProjects,
  recoverInterruptedChats,
  readConversation,
  readInterventions,
  readEntryDetail,
  readPolicyDocument,
  removeCustomProject,
  resolveAttachmentFile,
  saveAttachment,
  saveConfig,
  saveIntervention,
  safeId,
  setAutoTitleListener
} from "./collectors.js";
import type { AttachmentRef, InterventionRecord } from "./streamParser.js";
import type { ActiveRun, CliPreference, CliSnapshot, LedgerEntry, StudioConfig } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, "..", "dist");

const PORT = Number(process.env.PORT || readConfig().studioPort || 4325);
const HOST = "127.0.0.1";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".webm": "audio/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".ico": "image/x-icon"
};

let scheduler: Scheduler;
let ledgerErrors: ReturnType<typeof recentErrors> = [];

// Reuse normal ledger updates. Diagnostics must not trigger new quota or title jobs.
async function collectSnapshot(options: Parameters<typeof collectStudioSnapshot>[0]) {
  const snapshot = await collectStudioSnapshot(options);
  ledgerErrors = recentErrors(snapshot.ledger);
  return snapshot;
}

let simActiveRuns: ActiveRun[] = [];
let simLedger: LedgerEntry[] = [];
let simTimers: NodeJS.Timeout[] = [];

function clearSimulation() {
  for (const t of simTimers) clearTimeout(t);
  simTimers = [];
  simActiveRuns = [];
  simLedger = [];
}

function localHost(host = "") {
  return host === "127.0.0.1:" + PORT || host === "localhost:" + PORT;
}

function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!localHost(host)) return false;
  if (!origin) return true;
  return origin === "http://" + host || (process.env.TRIAD_DEV === "1" && origin === "http://127.0.0.1:5175");
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function readBody(req: http.IncomingMessage, maxBytes = 256 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw new RequestError("Payload too large", 413);
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks, size).toString("utf8");
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); }
  catch { throw new RequestError("Invalid JSON", 400); }
}

// Share pending scans. Chain single-CLI refreshes so concurrent links cannot
// overwrite each other or be reverted by an older full scan finishing late.
type Scan = Omit<CliSnapshot, "onboardingCompleted">;
let cliCache: { expires: number; scan: Promise<Scan> } | undefined;

async function cliSnapshot(fresh = false, changedId?: string): Promise<CliSnapshot> {
  if (fresh || !cliCache || cliCache.expires <= Date.now()) {
    cliCache = {
      expires: Date.now() + 30_000,
      scan: discoverClis().then(clis => ({ clis, scannedAt: new Date().toISOString() }))
    };
  } else if (changedId) {
    cliCache.scan = Promise.all([cliCache.scan, discoverClis({ only: changedId })]).then(([previous, [updated]]) => ({
      ...previous, clis: previous.clis.map(cli => cli.id === changedId ? updated : cli)
    }));
  }
  const pending = cliCache.scan;
  try {
    return { ...await pending, onboardingCompleted: readCliConfig().onboardingCompleted };
  } catch (error) {
    if (cliCache?.scan === pending) cliCache = undefined;
    throw error;
  }
}

function validCliPatch(body: unknown): body is CliPreference {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return false;
  return Object.entries(body).every(([key, value]) => {
    if (key === "linked" || key === "manualReady") return typeof value === "boolean";
    if (key !== "customPath" || typeof value !== "string" || /[\x00-\x1f]/.test(value)) return false;
    const file = value.trim();
    return !file || (file !== "~" && path.isAbsolute(expandHome(file)));
  });
}

function serveStatic(reqPath: string, res: http.ServerResponse) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Studio frontend not built yet. Run `npm run build`.");
    return;
  }

  const normalized = path.normalize(reqPath === "/" ? "/index.html" : reqPath).replace(/^(\.\.(\/|\\|$))+/, "");
  let target = path.join(DIST_DIR, normalized);
  if (!target.startsWith(DIST_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(DIST_DIR, "index.html");
  }

  const ext = path.extname(target);
  const headers: Record<string, string> = { "Content-Type": MIME[ext] || "application/octet-stream" };
  if (ext === ".html") headers["Cache-Control"] = "no-store";
  res.writeHead(200, headers);
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const host = req.headers.host || "";
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (!localHost(host)) {
    sendJson(res, 403, { error: "Forbidden host" });
    return;
  }
  if (!isAllowedOrigin(req.headers.origin, host)) {
    sendJson(res, 403, { error: "Forbidden origin" });
    return;
  }

  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const pathname = url.pathname;

  try {
    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true, service: "triad-studio", port: PORT });
      return;
    }

    if (pathname === "/api/diagnostics" && req.method === "GET") {
      try {
        const { clis } = await cliSnapshot();
        sendJson(res, 200, buildDiagnostics(clis, displayConfig().resolvedRoles, ledgerErrors,
          id => readInterventions(id).at(-1)?.error));
      } catch {
        sendJson(res, 500, { error: "无法生成诊断报告" });
      }
      return;
    }

    if (pathname === "/api/extensions" && req.method === "GET") {
      try { sendJson(res, 200, await scanExtensions()); }
      catch { sendJson(res, 500, { error: "无法读取扩展" }); }
      return;
    }

    const scheduleRoute = /^\/api\/schedules(?:\/([\w-]+)(\/run)?)?$/.exec(pathname);
    if (scheduleRoute) {
      const [, id, run] = scheduleRoute;
      if (!id && req.method === "GET") {
        sendJson(res, 200, { schedules: scheduler.list() });
      } else if (run && req.method === "POST") {
        const { schedule, done } = scheduler.run(id);
        done.catch(() => console.error("Unable to persist schedule result"));
        sendJson(res, 202, { schedule });
      } else if (!run && (id ? req.method === "PUT" : req.method === "POST")) {
        const body = await readBody(req).catch(() => null);
        sendJson(res, id ? 200 : 201, { schedule: scheduler.save(body, id) });
      } else if (id && !run && req.method === "DELETE") {
        scheduler.remove(id);
        sendJson(res, 200, { ok: true });
      } else {
        sendJson(res, 405, { error: "Method not allowed" });
      }
      return;
    }

    if (pathname === "/api/clis" && req.method === "GET") {
      sendJson(res, 200, await cliSnapshot(url.searchParams.get("fresh") === "1"));
      return;
    }

    if (pathname === "/api/clis/scan" && req.method === "POST") {
      sendJson(res, 200, await cliSnapshot(true));
      return;
    }

    const link = /^\/api\/clis\/([^/]+)\/link$/.exec(pathname);
    if (link && req.method === "PUT") {
      const id = link[1];
      if (!CLI_REGISTRY.some(cli => cli.id === id)) {
        sendJson(res, 404, { error: "未知 CLI" });
        return;
      }
      const patch = await readBody(req).catch(() => null);
      if (!validCliPatch(patch)) {
        sendJson(res, 400, { error: "无效的 CLI 设置" });
        return;
      }
      // A manual confirmation belongs to the selected executable.
      if (patch.customPath !== undefined && patch.customPath.trim() !== (readCliConfig().clis[id]?.customPath ?? "")) {
        patch.manualReady ??= false;
      }
      saveCliConfig({ clis: { [id]: patch } });
      if (id === "claude-code") claudeCodeUsage.clear();
      const snapshot = await cliSnapshot(false, id);
      sendJson(res, 200, { ok: true, cli: snapshot.clis.find(cli => cli.id === id), ...snapshot });
      return;
    }

    if (pathname === "/api/clis/onboarding" && req.method === "POST") {
      const body = await readBody(req).catch(() => null);
      if (!body || typeof body !== "object" || !("completed" in body) || typeof body.completed !== "boolean") {
        sendJson(res, 400, { error: "请提供引导完成状态" });
        return;
      }
      const { onboardingCompleted } = saveCliConfig({ onboardingCompleted: body.completed });
      sendJson(res, 200, { ok: true, onboardingCompleted });
      return;
    }

    if (pathname === "/api/snapshot" && req.method === "GET") {
      const forceQuota = url.searchParams.get("forceQuota") === "1";
      const snap = await collectSnapshot({ forceQuota, simActiveRuns, simLedger });
      sendJson(res, 200, snap);
      return;
    }

    if (pathname === "/api/quota/refresh" && req.method === "POST") {
      const snap = await collectSnapshot({ forceQuota: true, simActiveRuns, simLedger });
      broadcastSnapshot(snap);
      sendJson(res, 200, snap);
      return;
    }

    if (pathname === "/api/config" && req.method === "GET") {
      sendJson(res, 200, displayConfig());
      return;
    }

    if (pathname === "/api/models" && req.method === "GET") {
      const catalog = await collectModelsCatalog(false);
      sendJson(res, 200, catalog);
      return;
    }

    if (pathname === "/api/models/refresh" && req.method === "POST") {
      const catalog = await collectModelsCatalog(true);
      sendJson(res, 200, catalog);
      return;
    }

    if (pathname === "/api/config" && req.method === "PUT") {
      const body = (await readBody(req)) as Partial<StudioConfig>;
      const next = saveConfig(body);
      const snap = await collectSnapshot({ forceQuota: false, simActiveRuns, simLedger });
      broadcastSnapshot(snap);
      sendJson(res, 200, displayConfig(next));
      return;
    }

    if (pathname.startsWith("/api/stream/") && req.method === "GET") {
      const parts = pathname.split("/").filter(Boolean);
      const type = decodeURIComponent(parts[2] || "");
      const id = decodeURIComponent(parts[3] || "");
      if (!safeId(id)) {
        sendJson(res, 400, { ok: false, error: "无效记录标识" });
        return;
      }
      if (["codex-job", "consult", "event"].includes(type)) {
        const parsed = readConversation(type, id);
        sendJson(res, parsed.ok ? 200 : 404, parsed);
        return;
      }
      sendJson(res, 404, { ok: false, error: "不支持的会话类型" });
      return;
    }

    if (pathname === "/api/dictation" && req.method === "GET") {
      sendJson(res, 200, { local: canDictate });
      return;
    }

    if (pathname === "/api/dictation" && req.method === "POST") {
      if (!canDictate || !req.headers["content-type"]?.startsWith("audio/")) {
        sendJson(res, 415, { ok: false });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 20 * 1024 * 1024) {
          sendJson(res, 413, { ok: false });
          return;
        }
        chunks.push(chunk);
      }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        const text = await transcribe(Buffer.concat(chunks), url.searchParams.get("lang") || "", controller.signal);
        sendJson(res, 200, { ok: true, text });
      } catch {
        if (!res.destroyed) sendJson(res, 422, { ok: false });
      }
      return;
    }

    if (pathname === "/api/attachments" && req.method === "POST") {
      const body = (await readBody(req, 30 * 1024 * 1024)) as {
        name?: string;
        mimeType?: string;
        dataBase64?: string;
        durationSeconds?: number;
      };
      if (!body || typeof body.dataBase64 !== "string") {
        sendJson(res, 400, { ok: false, error: "缺少附件内容" });
        return;
      }
      const saved = saveAttachment({
        name: body.name || "attachment",
        mimeType: body.mimeType,
        dataBase64: body.dataBase64,
        durationSeconds: body.durationSeconds
      });
      sendJson(res, saved.ok ? 200 : 400, saved);
      return;
    }

    if (pathname.startsWith("/api/attachments/") && req.method === "GET") {
      const storedName = decodeURIComponent(pathname.slice("/api/attachments/".length));
      const fullPath = resolveAttachmentFile(storedName);
      if (!fullPath) {
        sendJson(res, 404, { ok: false, error: "附件不存在" });
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600"
      });
      fs.createReadStream(fullPath).pipe(res);
      return;
    }

    if (pathname === "/api/projects/choose" && req.method === "POST") {
      if (!req.headers["content-type"]?.startsWith("application/json")) {
        sendJson(res, 415, { ok: false });
        return;
      }
      try {
        sendJson(res, 200, { ok: true, cwd: await chooseProjectFolder() });
      } catch {
        sendJson(res, 500, { ok: false, error: "无法打开文件夹选择器" });
      }
      return;
    }

    if (pathname === "/api/intervene" && req.method === "POST") {
      const body = await readBody(req) as Record<string, unknown> | null;
      // Resume the saved plan, never a replacement prompt or a client-selected worker.
      if (body && typeof body === "object" && ["skipReviewer", "downgradeReviewer", "handoffCliId"].some(key => key in body)) {
        const taskId = safeId(body.taskId);
        const thread = taskId && conversationTarget(taskId);
        const turn = taskId && readInterventions(taskId).at(-1);
        const allowed = turn && turn.pending?.actions;
        const action = body.skipReviewer === true ? { skipReviewer: true } :
          body.downgradeReviewer === true ? { downgradeReviewer: true } :
          typeof body.handoffCliId === "string" && body.handoffCliId ? { handoffCliId: body.handoffCliId } : null;
        if (body.override !== undefined || !taskId || !thread || thread.entry.id !== taskId || !turn || !allowed || !action ||
          thread.turns.at(-1)?.id !== turn.id || turn.id !== body.interventionId || turn.status !== "blocked" ||
          [body.skipReviewer, body.downgradeReviewer, body.handoffCliId].filter(Boolean).length !== 1 ||
          (action.skipReviewer && !allowed.skipReviewer) || (action.downgradeReviewer && !allowed.downgradeReviewer) ||
          (action.handoffCliId && (turn.handoffCliId || action.handoffCliId !== allowed.handoffCliId ||
            !readCliConfig().clis[action.handoffCliId]?.linked))) {
          sendJson(res, 409, { ok: false, error: "此操作已失效，请刷新对话" });
          return;
        }
        const record: InterventionRecord = { ...turn, pending: undefined, error: undefined, status: "running" };
        const result = enqueueTurn({ taskId, taskType: thread.entry.detailSource?.type ?? "event",
          cwd: thread.entry.cwd, summary: thread.entry.summary, action, pending: turn.pending, record,
          changed: () => void pushLatest(false) });
        if (body.respondAsync === true) sendJson(res, 202, { ok: true, interventionId: record.id });
        else {
          const answer = await result;
          sendJson(res, answer.ok ? 200 : "blocked" in answer ? 409 : 500, { ...answer, interventionId: record.id });
        }
        return;
      }
      const rawTarget = body?.target === undefined ? "gemini" : body.target;
      const validAttachments = (body?.attachments ?? []) as AttachmentRef[];
      if (!Array.isArray(validAttachments) || validAttachments.length > 10 || validAttachments.some(file => {
        if (!file || typeof file.name !== "string" || typeof file.path !== "string" ||
          typeof file.mimeType !== "string" || !["file", "image", "audio"].includes(file.kind)) return true;
        const stored = path.basename(file.path);
        return path.parse(stored).name !== file.id || file.url !== "/api/attachments/" + encodeURIComponent(stored)
          || resolveAttachmentFile(stored) !== file.path || fs.statSync(file.path).size !== file.size;
      })) {
        sendJson(res, 400, { ok: false, error: "请提供有效附件" });
        return;
      }
      const rawText = typeof body?.text === "string" ? body.text.trim() : "";
      if (!body || !safeId(body.taskId) || typeof body.taskType !== "string" || !["codex-job", "consult", "event"].includes(body.taskType) ||
        typeof rawTarget !== "string" || !["gemini", "note", "codex", "claude"].includes(rawTarget) ||
        (!rawText && validAttachments.length === 0) ||
        rawText.length > 64000 || (body.cwd !== undefined && typeof body.cwd !== "string") ||
        (body.taskSummary !== undefined && typeof body.taskSummary !== "string") ||
        (body.interventionId !== undefined && !safeId(body.interventionId))) {
        sendJson(res, 400, { ok: false, error: "请提供有效任务和消息" });
        return;
      }
      let override: InterventionRecord["override"];
      try {
        if (body.override !== undefined && rawTarget !== "gemini" && rawTarget !== "codex") {
          throw new Error("请检查本轮的执行 CLI、模型和推理强度");
        }
        override = await validateTurnOverride(body.override);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : "所选 CLI 未连接或不可用" });
        return;
      }
      const starting = body.newChat === true;
      const thread = starting ? undefined : conversationTarget(body.taskId as string);
      const taskId = thread?.entry.id ?? body.taskId as string;
      if (thread) {
        body.taskType = thread.entry.detailSource?.type ?? body.taskType;
        body.cwd = thread.entry.cwd;
      }
      if (body.workerId !== undefined && !thread?.members.some(m => m.id === body.workerId && m.detailSource?.type === "codex-job")) {
        sendJson(res, 400, { ok: false, error: "无效任务标识" });
        return;
      }
      const target = rawTarget as InterventionRecord["target"];
      const text = rawText || `已附带 ${validAttachments.length} 个附件`;
      const existingChat = readChat(taskId);
      if (starting) {
        if (!chatId.test(taskId) || target !== "gemini" || body.taskType !== "event" || body.interventionId ||
            (body.projectName !== undefined && typeof body.projectName !== "string")) {
          sendJson(res, 400, { ok: false, error: "请提供有效任务和消息" });
          return;
        }
        if (existingChat) {
          sendJson(res, 409, { ok: false, error: "这条消息不能重复提交" });
          return;
        }
        try {
          const cwd = projectFolder(String(body.cwd ?? ""), String(body.projectName ?? ""));
          if (!readCustomProjects().some(project => project.cwd === cwd)) {
            const result = addCustomProject(cwd);
            if (!result.ok) throw new Error(result.error);
          }
          body.cwd = cwd;
        } catch (error) {
          sendJson(res, 400, { ok: false, error: error instanceof Error && !("code" in error) ? error.message : "添加项目失败" });
          return;
        }
      } else if (existingChat) {
        if (body.taskType !== "event") {
          sendJson(res, 409, { ok: false, error: "请等待当前回复完成" });
          return;
        }
        if (!fs.statSync(existingChat.cwd, { throwIfNoEntry: false })?.isDirectory()) {
          sendJson(res, 400, { ok: false, error: "目录不存在：" + existingChat.cwd });
          return;
        }
        body.cwd = existingChat.cwd;
      }
      const conversation = starting
        ? { ok: true, title: text.slice(0, 120), blocks: [], status: "queued" }
        : readConversation(String(body.taskType), taskId, true);
      if (!conversation.ok) {
        sendJson(res, 404, { ok: false, error: "任务不存在" });
        return;
      }
      const previous = body.interventionId ? readInterventions(taskId).find((item) => item.id === body.interventionId) : undefined;
      if (body.interventionId && (!previous || previous.pending || previous.handoffCliId || previous.downgraded || previous.text !== text || previous.target !== target ||
          !["blocked", "failed"].includes(previous.status || ""))) {
        sendJson(res, 409, { ok: false, error: "这条消息不能重复提交" });
        return;
      }
      const record: InterventionRecord = {
        id: previous?.id || randomUUID(), ts: previous?.ts || new Date().toISOString(), target, text, override,
        ...(validAttachments.length ? { attachments: validAttachments } : {}),
        readOnly: previous?.readOnly || body.write === false,
        status: target === "note" ? "completed" : "running", resultTs: new Date().toISOString()
      };
      if (target === "note") {
        saveIntervention(taskId, record);
        void pushLatest(false);
        sendJson(res, 200, { ok: true, interventionId: record.id });
        return;
      }
      const result = enqueueTurn({
        taskId, taskType: String(body.taskType), cwd: body.cwd as string | undefined, record,
        summary: (body.taskSummary as string | undefined)?.trim() || conversation.title,
        initial: starting ? { cwd: String(body.cwd), model: displayConfig().resolvedRoles.coordinator.model || "" } : undefined,
        workerId: (body.workerId as string | undefined) ?? thread?.codexId,
        changed: () => void pushLatest(false)
      });
      if (body.respondAsync === true) {
        const created = starting && readChat(taskId);
        sendJson(res, 202, { ok: true, interventionId: record.id, entry: created ? chatLedgerEntry(created) : undefined });
      } else {
        const answer = await result;
        sendJson(res, answer.ok ? 200 : "blocked" in answer ? 409 : 500, { ...answer, interventionId: record.id });
      }
      return;
    }

    if (/^\/api\/jobs\/[^/]+\/cancel$/.test(pathname) && req.method === "POST") {
      const id = decodeURIComponent(pathname.split("/")[3]);
      if (!safeId(id)) {
        sendJson(res, 400, { ok: false, error: "无效任务标识" });
        return;
      }
      const body = await readBody(req) as {runToken?: string; executionId?: string} | null;
      const result = await cancelCodexTask(id, body?.runToken, body?.executionId);
      void pushLatest(false);
      sendJson(res, result.ok ? 200 : result.conflict ? 409 : 500, result);
      return;
    }

    if (pathname.startsWith("/api/detail/") && req.method === "GET") {
      const parts = pathname.split("/").filter(Boolean);
      const type = decodeURIComponent(parts[2] || "");
      const id = decodeURIComponent(parts[3] || "");
      const detail = readEntryDetail(type, id);
      sendJson(res, detail.ok ? 200 : 404, detail);
      return;
    }

    if (pathname === "/api/projects" && req.method === "POST") {
      const body = (await readBody(req)) as { cwd?: string; name?: string };
      if (!body.cwd?.trim()) {
        sendJson(res, 400, { ok: false, error: "请输入项目目录路径" });
        return;
      }
      const result = addCustomProject(body.cwd, body.name);
      if (!result.ok) {
        sendJson(res, 400, result);
        return;
      }
      const snap = await collectSnapshot({ forceQuota: false, simActiveRuns, simLedger });
      broadcastSnapshot(snap);
      sendJson(res, 200, { ok: true, project: result.project, snapshot: snap });
      return;
    }

    if (pathname.startsWith("/api/projects/") && req.method === "DELETE") {
      const projectId = decodeURIComponent(pathname.slice("/api/projects/".length));
      removeCustomProject(projectId);
      const snap = await collectSnapshot({ forceQuota: false, simActiveRuns, simLedger });
      broadcastSnapshot(snap);
      sendJson(res, 200, { ok: true, snapshot: snap });
      return;
    }

    if (pathname === "/api/policy" && req.method === "GET") {
      sendJson(res, 200, readPolicyDocument());
      return;
    }

    // Structured orders skip orchestration but share the same permissions,
    // quota checks, intervention log and confirmation flow as chat turns.
    if (req.method === "POST" && (pathname === "/api/dispatch/codex" || pathname === "/api/consult/claude")) {
      const body = await readBody(req) as Record<string, unknown> | null;
      if (typeof body?.summary !== "string" || !body.summary.trim() ||
          typeof body.prompt !== "string" || !body.prompt.trim() ||
          (body.cwd !== undefined && typeof body.cwd !== "string")) {
        sendJson(res, 400, { ok: false, error: "缺少必填的 summary 或 prompt" });
        return;
      }
      const target = pathname.endsWith("codex") ? "codex" : "claude";
      if (body.priority !== undefined && body.priority !== "normal" && body.priority !== "high") {
        throw new RequestError("无效的任务优先级", 400);
      }
      const folder = body.cwd?.trim() ?? "";
      if (target === "codex" && !folder) throw new RequestError("请填写完整的文件夹路径", 400);
      let cwd: string;
      try { cwd = folder ? projectFolder(folder, "") : consultationFolder(); }
      catch (error) {
        throw new RequestError(error instanceof Error && !("code" in error) ? error.message : "添加项目失败", 400);
      }
      const roles = displayConfig().resolvedRoles;
      const slot = target === "codex" ? roles.executor : roles.reviewer;
      const taskId = "chat-" + randomUUID();
      const record: InterventionRecord = { id: randomUUID(), ts: new Date().toISOString(), target,
        text: body.prompt.trim(), readOnly: target === "claude" || body.write !== true, status: "running" };
      const result = enqueueTurn({ taskId, taskType: "event", cwd, record, summary: body.summary.trim(),
        initial: { cwd, model: slot.model || slot.cliId },
        manual: { heavy: body.heavy === true, priority: target === "codex" ? body.priority ?? "normal" : undefined,
          reason: typeof body.reason === "string" ? body.reason : undefined,
          domain: typeof body.domain === "string" ? body.domain : undefined },
        changed: () => void pushLatest(false) });
      const ids = { taskId, interventionId: record.id };
      if (body.respondAsync === true) sendJson(res, 202, { ok: true, ...ids });
      else {
        const answer = await result;
        sendJson(res, answer.ok ? 200 : "blocked" in answer ? 409 : 500, { ...answer, ...ids });
      }
      return;
    }

    if (pathname === "/api/demo/pulse" && req.method === "POST") {
      const mode = url.searchParams.get("mode") || "flow";
      triggerDemoSimulation(mode);
      const snap = await collectSnapshot({ forceQuota: false, simActiveRuns, simLedger });
      broadcastSnapshot(snap);
      sendJson(res, 200, { ok: true, mode, message: "演练流转已启动（纯本地演示，不消耗额度）" });
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    serveStatic(pathname, res);
  } catch (err) {
    sendJson(res, err instanceof ScheduleError || err instanceof RequestError ? err.status : 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

const wss = new WebSocketServer({
  server,
  path: "/ws",
  verifyClient: (info: { origin: string; req: http.IncomingMessage }) => isAllowedOrigin(info.origin, info.req.headers.host)
});

function broadcastSnapshot(snap: unknown) {
  const payload = JSON.stringify({ type: "snapshot", data: snap });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

async function pushLatest(forceQuota = false) {
  const snap = await collectSnapshot({ forceQuota, simActiveRuns, simLedger });
  broadcastSnapshot(snap);
}

function triggerDemoSimulation(mode = "flow") {
  clearSimulation();
  const now = new Date().toISOString();
  const simConsultId = "demo-consult-aesthetic";
  const simCodexId = "demo-codex-motion";

  if (mode === "blocked") {
    simLedger = [
      {
        id: "demo-consult-blocked",
        timestamp: now,
        from: "gemini",
        to: "claude",
        channel: "claude",
        domain: "aesthetic",
        kind: "consult",
        model: "claude-opus-5-5-medium",
        status: "blocked",
        needsHuman: true,
        projectId: "",
        projectName: "triad-studio",
        summary: "[演练] 触发退出码 42 守门拦截演示",
        cwd: "~/Documents/triad-studio",
        durationMs: 0,
        quotaRemaining: 12,
        guardNote: "本地演练 · Claude 剩余 12% < 15% 拦截阈值（exit 42）",
        detailSource: null,
        simulated: true
      }
    ];
    simTimers.push(
      setTimeout(() => {
        clearSimulation();
        void pushLatest(false);
      }, 10000)
    );
    return;
  }

  // Step 1 (0s - 3.5s): Gemini -> Claude aesthetic direction
  simActiveRuns = [
    {
      id: simConsultId,
      agent: "claude",
      from: "gemini",
      to: "claude",
      domain: "aesthetic",
      model: "claude-opus-5-5-medium",
      summary: "[演练] 动效开场分镜与排版节奏定调",
      cwd: "~/Documents/triad-studio",
      startedAt: now,
      source: "simulation"
    }
  ];
  simLedger = [
    {
      id: simConsultId,
      timestamp: now,
      from: "gemini",
      to: "claude",
      channel: "claude",
      domain: "aesthetic",
      kind: "consult",
      model: "claude-opus-5-5-medium",
      status: "running",
      needsHuman: false,
      projectId: "",
      projectName: "triad-studio",
      summary: "[演练] 动效开场分镜与排版节奏定调",
      cwd: "~/Documents/triad-studio",
      durationMs: null,
      quotaRemaining: 100,
      guardNote: "本地演练 · 未实际消耗额度",
      detailSource: null,
      simulated: true
    }
  ];

  // Step 2 (3.5s - 7.5s): Claude returns, Gemini dispatches to Codex
  simTimers.push(
    setTimeout(() => {
      const t2 = new Date().toISOString();
      simActiveRuns = [
        {
          id: simCodexId,
          agent: "codex",
          from: "gemini",
          to: "codex",
          domain: "motion",
          model: "codex-pro",
          summary: "[演练] 按定调规范批量生成 Remotion 动效组件与单测",
          cwd: "~/Documents/triad-studio",
          startedAt: t2,
          source: "simulation"
        }
      ];
      simLedger = [
        {
          id: simCodexId,
          timestamp: t2,
          from: "gemini",
          to: "codex",
          channel: "codex",
          domain: "motion",
          kind: "task",
          model: "codex-pro",
          status: "running",
          needsHuman: false,
          projectId: "",
          projectName: "triad-studio",
          summary: "[演练] 按定调规范批量生成 Remotion 动效组件与单测",
          cwd: "~/Documents/triad-studio",
          durationMs: null,
          quotaRemaining: null,
          guardNote: "本地演练 · 未实际消耗额度",
          detailSource: null,
          simulated: true
        },
        {
          ...simLedger[0],
          status: "completed",
          durationMs: 3500
        }
      ];
      void pushLatest(false);
    }, 3500)
  );

  // Step 3 (8s): Both done, clear active
  simTimers.push(
    setTimeout(() => {
      simActiveRuns = [];
      simLedger = simLedger.map((item) =>
        item.status === "running" ? { ...item, status: "completed", durationMs: 4200 } : item
      );
      void pushLatest(false);
    }, 8000)
  );

  // Step 4 (16s): Clean demo rows from memory
  simTimers.push(
    setTimeout(() => {
      clearSimulation();
      void pushLatest(false);
    }, 16000)
  );
}

wss.on("connection", async (ws) => {
  const snap = await collectSnapshot({ forceQuota: false, simActiveRuns, simLedger });
  ws.send(JSON.stringify({ type: "snapshot", data: snap }));
});

// Watch local telemetry & Codex jobs directory for live updates
let debounceTimer: NodeJS.Timeout | null = null;
function scheduleBroadcast() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void pushLatest(false);
  }, 250);
}

for (const dir of [TRI_BODY_DIR, CODEX_JOBS_DIR, INTERVENTIONS_DIR]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.watch(dir, { recursive: false }, () => scheduleBroadcast()).on("error", () => {
      // Periodic reconciliation remains available if the OS exhausts watchers.
    });
  } catch {
    // Non-fatal if watch unavailable
  }
}

// Periodic reconciliation every 15 seconds
setInterval(() => {
  if (wss.clients.size > 0) {
    void pushLatest(false);
  }
}, 15000);

setAutoTitleListener(() => {
  void pushLatest(false);
});

server.listen(PORT, HOST, () => {
  recoverInterruptedChats();
  scheduler = new Scheduler();
  setInterval(() => {
    try { scheduler.tick(); }
    catch { console.error("Unable to update schedules"); }
  }, 1000).unref();
  recoverDeliveries(() => void pushLatest(false));
  console.log(`Studio server listening on http://${HOST}:${PORT}`);
  // Warm initial snapshot so any untitled recent tasks get auto-summarized right away.
  void collectSnapshot({ forceQuota: false, simActiveRuns, simLedger });
});
