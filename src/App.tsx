import { t, useLocale } from "./i18n";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { NewChatPane, type ChatDraft } from "./components/NewChatPane";
import { ConversationPane } from "./components/ConversationPane";
import { OperationsSheet } from "./components/OperationsSheet";
import { Wordmark } from "./ui/brand/Wordmark";
import { useScrollActivity } from "./ui/primitives/useScrollActivity";
import { InlineQuotaStrip } from "./components/InlineQuotaStrip";
import { CliOnboardingModal } from "./components/CliOnboardingModal";
import { useCliLinks } from "./components/CliLinkList";
import { ScheduleModal } from "./components/ScheduleModal";
import { useSchedules } from "./components/useSchedules";
import { ExtensionsDrawer } from "./components/ExtensionsDrawer";
import { FeedbackModal } from "./components/FeedbackModal";
import { SettingsPanel } from "./components/SettingsPanel";
import { useTaskUnread } from "./components/useTaskUnread";
import { TaskListPane } from "./components/TaskListPane";
import type { Schedule, ModelsCatalog, StudioConfig, StudioSnapshot, StudioTool } from "./types";
import {
  AgentLogo, Tooltip,
  CommandPalette,
  Icon,
  DotWave, EmptyState, WorkspaceLoading,
  StatusPill,
  type Wallpaper,
  type Agent,
  type CommandItem
} from "./ui";

function storedPreference(key: string, fallback: string) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

export default function App() {
  useScrollActivity();
  const language = useLocale();
  useLayoutEffect(() => { document.documentElement.lang = language; }, [language]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const [mobilePane, setMobilePane] = useState<"list" | "conversation">("list");
  const [snapshot, setSnapshot] = useState<StudioSnapshot | null>(null);
  const acceptSnapshot = useCallback((next: StudioSnapshot) => {
    setSnapshot(prev => prev && prev.generatedAt > next.generatedAt ? prev : next);
  }, []);
  const { unread, markRead } = useTaskUnread(snapshot?.ledger);
  const [connected, setConnected] = useState(false);
  const [refreshingQuota, setRefreshingQuota] = useState(false);
  const [agentFilter, setAgentFilter] = useState<"all" | Agent>("all");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedWorker, setSelectedWorker] = useState<string>();
  const [draft, setDraft] = useState<ChatDraft | null>(null);
  const [collapsed, setCollapsed] = useState(() => storedPreference("studio-sidebar-collapsed", "false") === "true");
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 760px)").matches);
  useEffect(() => {
    const media = matchMedia("(max-width: 760px)");
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const railToggle = useRef<HTMLButtonElement>(null);
  const toggleLabel = t(collapsed ? "展开侧栏" : "收起侧栏");
  useEffect(() => {
    try { localStorage.setItem("studio-sidebar-collapsed", String(collapsed)); } catch { /* session only */ }
  }, [collapsed]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.isComposing || e.key.toLowerCase() !== "b"
        || document.querySelector("dialog[open]") || !railToggle.current?.offsetWidth) return;
      e.preventDefault();
      if (e.repeat) return;
      if (document.activeElement?.closest("#studio-sidebar, .sp-resizer")) railToggle.current.focus();
      setCollapsed(prev => !prev);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const [leftWidth, setLeftWidth] = useState(348);
  const [opsOpen, setOpsOpen] = useState(false);
  const [opsTab, setOpsTab] = useState<"codex" | "claude">("codex");
  const [opsCwd, setOpsCwd] = useState<string | undefined>(undefined);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [tool, setTool] = useState<StudioTool>();
  const schedules = useSchedules();
  const [scheduleId, setScheduleId] = useState<string>();
  const [revealSchedule, setRevealSchedule] = useState<Schedule>();
  const schedule = schedules.tasks.find(task => task.id === scheduleId);
  useEffect(() => {
    if (tool === "schedules" && scheduleId && !schedule) setTool(undefined);
  }, [tool, scheduleId, schedule]);
  const cliLinks = useCliLinks();
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const checkFirstRun = useRef(true);
  const [toast, setToast] = useState<{ id: number; text: string; icon?: string } | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() => storedPreference("studio-theme", "dark") === "light" ? "light" : "dark");
  const modeLabel = t(theme === "dark" ? "切换到浅色模式" : "切换到深色模式");
  const [wallpaper, setWallpaper] = useState<Wallpaper>(() => {
    const saved = storedPreference("studio-wallpaper", "");
    if (!saved && storedPreference("triad-particles", "true") === "false") return "plain";
    return saved === "wave" || !saved ? "wave" : "plain";
  });
  useEffect(() => {
    try { localStorage.setItem("studio-wallpaper", wallpaper); } catch { /* In-memory preference only. */ }
  }, [wallpaper]);
  const [loadError, setLoadError] = useState("");

  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const clampWidth = (value: number) => Math.max(300, Math.min(420, value));

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.themeChanging = "";
    root.dataset.theme = theme;
    // Commit both palettes together, even when the pointer rests on a control.
    void root.offsetWidth;
    const frame = requestAnimationFrame(() => { delete root.dataset.themeChanging; });
    try { localStorage.setItem("studio-theme", theme); } catch { /* The current theme still works without storage. */ }
    return () => { cancelAnimationFrame(frame); delete root.dataset.themeChanging; };
  }, [theme]);

  const notify = useCallback((text: string, icon?: string) => {
    setToast({ id: Date.now(), text, icon });
  }, []);

  const { data: cliData, request: requestClis, error: cliError } = cliLinks;
  const [models, setModels] = useState<ModelsCatalog>();
  const [modelsFailed, setModelsFailed] = useState(false);
  const catalogRequest = useRef<AbortController | null>(null);
  const loadModelOptions = useCallback(async () => {
    void requestClis("load");
    catalogRequest.current?.abort();
    const request = new AbortController();
    catalogRequest.current = request;
    setModelsFailed(false);
    try {
      const response = await fetch("/api/models", { signal: request.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!request.signal.aborted) setModels(data);
    } catch {
      if (!request.signal.aborted) setModelsFailed(true);
    }
  }, [requestClis]);
  useEffect(() => () => catalogRequest.current?.abort(), []);
  const modelOptions = {
    models, loadModelOptions, linkedClis: cliData?.clis.filter(cli => cli.linked),
    error: cliError ?? (modelsFailed ? "刷新模型列表失败" as const : undefined)
  };

  useEffect(() => {
    if (!checkFirstRun.current || !snapshot) return;
    // Wait for actual history, and don't interrupt work started during a slow scan.
    if (snapshot.ledger.length || snapshot.activeRuns.length || settingsOpen || paletteOpen || opsOpen || tool || draft) {
      checkFirstRun.current = false;
      return;
    }
    if (!cliData && !cliError) {
      void requestClis("load");
      return;
    }
    checkFirstRun.current = false;
    setDraft({ id: "chat-" + crypto.randomUUID(), cwd: "", manual: false });
    if (!snapshot.projects.length) setMobilePane("conversation");
    if (cliData?.onboardingCompleted === false && !cliData.clis.some(cli => cli.linked)) setOnboardingOpen(true);
  }, [snapshot, settingsOpen, paletteOpen, opsOpen, tool, draft, cliData, cliError, requestClis]);

  const openOnboarding = useCallback(() => {
    checkFirstRun.current = false;
    setOnboardingOpen(true);
    void requestClis("load");
  }, [requestClis]);

  async function closeOnboarding() {
    setOnboardingOpen(false);
    try {
      const response = await fetch("/api/clis/onboarding", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ completed: true })
      });
      if (!response.ok) throw new Error();
    } catch { notify(t("未能保存引导状态"), "!"); }
  }

  const fetchSnapshot = useCallback(async (forceQuota = false) => {
    setLoadError("");
    try {
      const res = await fetch(`/api/snapshot${forceQuota ? "?forceQuota=1" : ""}`);
      if (!res.ok) throw new Error(t("连接工作台失败"));
      const next = await res.json() as StudioSnapshot;
      acceptSnapshot(next);
      setLoadError("");
      return next;
    } catch (cause) { setLoadError(cause instanceof Error ? cause.message : t("加载失败")); }
  }, []);

  useEffect(() => {
    void fetchSnapshot(false);

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "snapshot" && msg.data) {
            acceptSnapshot(msg.data as StudioSnapshot);
          }
        } catch {
          // Ignore malformed WS message
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (!closed) reconnectTimer = window.setTimeout(connect, 2000);
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [fetchSnapshot]);

  useEffect(() => {
    if (!snapshot) return;
    setSelectedTaskId(id => {
      const known = snapshot.ledger.some(entry => entry.id === id || entry.detailSource?.id === id)
        || snapshot.activeRuns.some(run => run.id === id);
      return known ? id : snapshot.ledger[0]?.id ?? snapshot.activeRuns[0]?.id ?? null;
    });
  }, [snapshot]);

  const handleRefreshQuota = useCallback(async () => {
    setRefreshingQuota(true);
    try {
      const res = await fetch("/api/quota/refresh", { method: "POST" });
      if (!res.ok) throw new Error(t("刷新额度失败"));
      acceptSnapshot((await res.json()) as StudioSnapshot);
      notify(t("额度已更新"));
    } catch (cause) { notify(cause instanceof Error ? cause.message : t("刷新额度失败"), "!"); }
    finally {
      setRefreshingQuota(false);
    }
  }, [notify]);

  const openOps = useCallback((tab: "codex" | "claude", cwd?: string) => {
    setSettingsOpen(false);
    setOpsTab(tab);
    setOpsCwd(cwd);
    setOpsOpen(true);
  }, []);

  const startChat = useCallback((cwd = "") => {
    setDraft(current => current?.cwd === cwd && current.manual === !!cwd ? current : { id: "chat-" + crypto.randomUUID(), cwd, manual: !!cwd });
    setMobilePane("conversation");
  }, []);

  // A snapshot can arrive before the first request returns. Only open this
  // conversation if the user is still in the draft that created it.
  useLayoutEffect(() => {
    if (!draft) return;
    const created = draft.created;
    if (!created && !snapshot?.ledger.some(entry => entry.id === draft.id)) return;
    if (created) {
      // A slow quota refresh may delay the next full snapshot after HTTP 202.
      setSnapshot(prev => !prev || prev.ledger.some(entry => entry.id === created.id) ? prev : {
        ...prev, ledger: [created, ...prev.ledger],
        generatedAt: prev.generatedAt > created.timestamp ? prev.generatedAt : created.timestamp
      });
    }
    setSelectedWorker(undefined);
    setSelectedTaskId(draft.id);
    setDraft(null);
  }, [snapshot, draft]);

  const handleConfigSaved = useCallback(
    (next: StudioConfig) => {
      setSnapshot((prev) => (prev ? { ...prev, config: next } : prev));
      void fetchSnapshot(false);
    },
    [fetchSnapshot]
  );

  const selectTask = (id: string, source = snapshot) => {
    const run = source?.activeRuns.find(run => run.id === id);
    setSelectedWorker(run?.source === "codex-job" ? run.id : undefined);
    id = run?.conversationId ?? id;
    const entry = source?.ledger.find(item => item.id === id || item.detailSource?.id === id);
    if (entry) markRead(entry);
    setDraft(null);
    setSelectedTaskId(id);
    setMobilePane("conversation");
  };
  // An active run can arrive before its ledger entry, or be linked by detailSource.id.
  const selectedRun = snapshot?.activeRuns.find(run => run.id === selectedTaskId);
  const selectedEntry = snapshot?.ledger.find(entry => entry.id === selectedTaskId || entry.detailSource?.id === selectedTaskId)
    ?? (selectedRun ? null : snapshot?.ledger[0] ?? null);

  const workspace = draft ? (draft.manual ? draft.cwd.trim() : "") : selectedEntry?.cwd ?? selectedRun?.cwd ?? "";
  const openSchedules = useCallback((id?: string) => {
    setScheduleId(id);
    setTool("schedules");
    void requestClis("load");
  }, [requestClis]);
  const tools = useMemo<CommandItem[]>(() => [
    { id: "schedules", label: t("定时任务"), keywords: "schedule automation cron 自动化 调度", icon: <Icon name="clock" />,
      onSelect: () => openSchedules() },
    { id: "extensions", label: t("已安装 Skills 与 MCP"), keywords: "extensions 扩展 插件", icon: <Icon name="layers" />,
      onSelect: () => setTool("extensions") },
    { id: "feedback", label: t("诊断与反馈"), keywords: "diagnostics feedback github issues 脱敏", icon: <Icon name="file" />,
      onSelect: () => setTool("feedback") }
  ], [language, openSchedules]);

  const commands = useMemo<CommandItem[]>(() => [
    { id: "new-chat", label: t("新对话"), keywords: "new chat 新建对话 添加项目", icon: <Icon name="plus" />, onSelect: () => startChat(), disabled: !snapshot },
    { id: "dispatch", label: t("新建结构化任务单"), keywords: "codex task 派单", icon: <AgentLogo agent="codex" size="md" />, onSelect: () => openOps("codex"), disabled: !snapshot },
    { id: "consult", label: t("请示 Claude"), keywords: "claude consult", icon: <AgentLogo agent="claude" size="md" />, onSelect: () => openOps("claude"), disabled: !snapshot },
    { id: "settings", label: t("设置"), keywords: "settings background language access models 语言 語言 背景 权限 權限 模型", icon: <Icon name="sliders" size="md" />, onSelect: () => setSettingsOpen(true) },
    { id: "cli-onboarding", label: t("本地 CLI 引导"), keywords: "link workbuddy onboarding 扫描 连接", icon: <Icon name="terminal" />, onSelect: openOnboarding },
    ...tools,
    { id: "refresh", label: t("刷新额度"), keywords: "quota refresh", icon: <Icon name="refresh" size="md" />, onSelect: handleRefreshQuota, disabled: refreshingQuota || !snapshot }
  ], [tools, startChat, openOps, openOnboarding, handleRefreshQuota, refreshingQuota, snapshot, language]);

  return (
    <div className="sp-shell s-ui" data-wallpaper={wallpaper} data-collapsed={collapsed && !compact}>
      {wallpaper === "wave" && <div className="sp-wallpaper" aria-hidden="true"><DotWave /></div>}
      <Tooltip />
      <header className="sp-topbar">
        <div className="sp-brand-group">
          <div className="sp-brand" data-tip={connected ? t("已连接") : t("重连中")}>
            <svg className="sp-brand-mark" viewBox="0 0 331.5 270" fill="currentColor" aria-hidden="true">
              <use href="/triad.svg#triad-mark" />
            </svg>
            <Wordmark />
            <span className="s-sr-only" role="status">{connected ? t("已连接") : t("重连中")}</span>
          </div>
          <button type="button" ref={railToggle} className="sp-icon-btn sp-rail-toggle"
            aria-label={toggleLabel} data-tip={toggleLabel + " · ⌘B"} aria-expanded={!collapsed}
            aria-controls={snapshot ? "studio-sidebar" : undefined} aria-keyshortcuts="Meta+B Control+B"
            onClick={() => setCollapsed(prev => !prev)}><Icon name="panelLeft" size="lg" /></button>
        </div>
        <div className="sp-topbar-right">
          <InlineQuotaStrip config={snapshot?.config} runs={snapshot?.activeRuns} quota={snapshot?.quota} onRefresh={handleRefreshQuota} refreshing={refreshingQuota} />
          <div className="sp-topbar-actions">
            <button type="button" className="sp-icon-btn sp-mode-switch" aria-label={modeLabel} data-tip={modeLabel}
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
              <Icon key={theme} name={theme === "dark" ? "sun" : "moon"} size="md" />
            </button>
            <button type="button" className="sp-icon-btn sp-settings-trigger" ref={settingsTrigger} onClick={() => setSettingsOpen(true)} aria-controls={settingsOpen ? "studio-settings" : undefined} aria-label={t("设置")} data-tip={t("设置")} aria-haspopup="dialog" aria-expanded={settingsOpen}><Icon name="sliders" size="md" /></button>
          </div>
        </div>
      </header>

      {!snapshot ? (loadError
        ? <EmptyState kind="error" title={t("工作台暂时无法连接")} hint={loadError}>
            <button type="button" className="sp-btn-ink" onClick={() => void fetchSnapshot(false)}>{t("重新连接")}</button>
          </EmptyState>
        : <WorkspaceLoading />) : <main className="sp-workspace" data-mobile-pane={mobilePane}>
        <nav className="sp-mobile-nav" aria-label={t("工作区视图")}>
          <button type="button" aria-pressed={mobilePane === "list"} onClick={() => setMobilePane("list")}>{t("任务列表")}</button>
          <button type="button" aria-pressed={mobilePane === "conversation"} onClick={() => setMobilePane("conversation")}>{t("对话")}</button>
        </nav>
        <TaskListPane collapsed={collapsed && !compact} width={leftWidth} snapshot={snapshot} projects={snapshot.projects} entries={snapshot.ledger}
          selectedId={draft ? null : selectedEntry?.id ?? selectedRun?.id ?? null} agentFilter={agentFilter}
          onSelectAgentFilter={setAgentFilter} onSelect={selectTask} unread={unread} onNewChat={startChat} onSchedules={openSchedules}
          schedules={schedules.tasks} revealSchedule={revealSchedule} schedulesFailed={schedules.failed} onRetry={schedules.refresh} />
        <div className="sp-resizer" inert={collapsed} role="separator" aria-orientation="vertical" aria-label={t("调整任务列表宽度")}
          aria-valuemin={300} aria-valuemax={420} aria-valuenow={leftWidth} tabIndex={0}
          onKeyDown={event => {
            const widths: Record<string, number> = { Home: 300, End: 420, ArrowLeft: leftWidth - 12, ArrowRight: leftWidth + 12 };
            if (event.key in widths) { event.preventDefault(); setLeftWidth(clampWidth(widths[event.key])); }
          }}
          onPointerDown={event => {
            if (event.button !== 0 || drag.current) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { pointer: event.pointerId, x: event.clientX, width: leftWidth };
          }}
          onPointerMove={event => {
            if (drag.current?.pointer === event.pointerId) setLeftWidth(clampWidth(drag.current.width + event.clientX - drag.current.x));
          }}
          onPointerUp={event => {
            if (drag.current?.pointer !== event.pointerId) return;
            setLeftWidth(clampWidth(drag.current.width + event.clientX - drag.current.x));
            drag.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }}
          onLostPointerCapture={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }} />
        {draft ? <NewChatPane modelContext={{ config: snapshot.config, ...modelOptions }} key={draft.id} draft={draft}
              onUpdate={patch => setDraft(current => current?.id === draft.id ? { ...current, ...patch } : current)}
              onCancel={() => setDraft(null)} onRefresh={() => void fetchSnapshot(false)} />
          : <ConversationPane modelContext={{ config: snapshot.config, ...modelOptions }} key={selectedEntry?.id ?? selectedRun?.id ?? "empty"}
              entry={selectedEntry} activeRun={selectedRun}
              refreshKey={snapshot.generatedAt} onChanged={() => void fetchSnapshot(false)}
              runs={snapshot.activeRuns} selectedWorker={selectedWorker} onSelectWorker={setSelectedWorker}
              onNewChat={() => startChat()} onOpenConsult={() => openOps("claude", selectedEntry?.cwd)} />}
      </main>}

      {settingsOpen && <SettingsPanel anchor={settingsTrigger} onClose={() => setSettingsOpen(false)}
        tools={tools.filter(item => item.id !== "schedules")} quota={snapshot?.quota} cliLinks={cliLinks} onOpenOnboarding={openOnboarding}
        wallpaper={wallpaper} onWallpaperChange={setWallpaper}
        config={snapshot?.config} onConfigSaved={handleConfigSaved} onNotify={notify} />}
      {snapshot && <OperationsSheet open={opsOpen} initialTab={opsTab} defaultCwd={opsCwd ?? workspace} snapshot={snapshot}
        failedRounds={draft || selectedEntry?.simulated ? 0 : selectedEntry?.failedExecutionRounds ?? 0} onClose={() => setOpsOpen(false)} onSuccess={(msg, focusId) => {
        notify(msg);
        if (focusId) selectTask(focusId);
        void fetchSnapshot(false);
      }} />}
      <CommandPalette commands={commands} open={paletteOpen} onOpenChange={setPaletteOpen} />
      {onboardingOpen && <CliOnboardingModal links={cliLinks} onClose={() => void closeOnboarding()} />}
      {tool === "schedules" && (!scheduleId || schedule) && <ScheduleModal cwd={workspace}
        projects={snapshot?.projects ?? []} task={schedule} clis={cliData?.clis}
        executor={snapshot?.config.resolvedRoles?.executor.cliId ?? "codex"} onClose={() => setTool(undefined)}
        onChange={(id, next, reveal) => {
          schedules.update(id, next);
          if (reveal && next) {
            setCollapsed(false);
            setMobilePane("list");
            setAgentFilter("all");
            setRevealSchedule(next);
          }
        }}/>}
      {tool === "extensions" && <ExtensionsDrawer onClose={() => setTool(undefined)} />}
      {tool === "feedback" && <FeedbackModal onClose={() => setTool(undefined)} />}
      {toast && <StatusPill key={toast.id} icon={toast.icon === "!" ? <Icon name="warning" size="sm" /> : toast.icon} onDismiss={() => setToast(null)}>{toast.text}</StatusPill>}
    </div>
  );
}
