import { cliLogo, cliNames, resolveRoleBindings, roleFor } from "../../server/routing";
import { t } from "../i18n";
import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LedgerEntry, ProjectSummary, Schedule, StudioSnapshot } from "../types";
import { AGENT_BRAND, AgentLogo, EmptyState, Icon, type Agent } from "../ui";
import { formatDateTimeCompact, formatDuration } from "../utils/format";
import { ModelStatusCard } from "./ModelStatusCard";
import { RunStatusIcon } from "./RunStatusIcon";

interface TaskListPaneProps {
  width: number;
  collapsed: boolean;
  snapshot: StudioSnapshot;
  projects: ProjectSummary[];
  entries: LedgerEntry[];
  selectedId: string | null;
  agentFilter: "all" | Agent;
  onSelectAgentFilter: (agent: "all" | Agent) => void;
  unread: (entry: LedgerEntry) => boolean;
  onSelect: (id: string) => void;
  onNewChat: (cwd?: string) => void;
  onSchedules: (id?: string) => void;
  schedules: Schedule[];
  revealSchedule?: Schedule;
  schedulesFailed: boolean;
  onRetry: () => void;
}

type StatusFilter = "all" | "running" | "needs_human";

export const TaskListPane: React.FC<TaskListPaneProps> = ({
  width, collapsed,
  snapshot,
  projects,
  entries,
  selectedId,
  agentFilter,
  onSelectAgentFilter,
  unread,
  onSelect,
  onNewChat, onSchedules, schedules, revealSchedule, schedulesFailed, onRetry
}) => {
  const [filter, setFilter] = useState<StatusFilter>("all");
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});

  const selectedProjectId = entries.find(entry => entry.id === selectedId)?.projectId;
  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((item) => {
      if (agentFilter !== "all" && item.from !== agentFilter && item.to !== agentFilter && item.channel !== agentFilter && !item.participants?.includes(agentFilter)) return false;
      if (filter === "running" && item.status !== "running") return false;
      if (filter === "needs_human" && !item.needsHuman && item.status !== "blocked" && item.status !== "failed") return false;
      if (q) {
        const hay = `${item.summary} ${item.projectName} ${item.model} ${item.domain} ${item.cwd}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, agentFilter, filter, query]);

  const folders = useMemo(() => {
    const result = new Map<string, Pick<ProjectSummary, "id" | "cwd" | "name">>(projects.map(p => [p.cwd, p]));
    for (const { cwd } of schedules) {
      if (!result.has(cwd)) result.set(cwd, { cwd, id: "folder-" + encodeURIComponent(cwd), name: cwd.split(/[\\/]/).pop() || cwd });
    }
    return result;
  }, [projects, schedules]);
  const groupedProjects = useMemo(() => {
    const byProject = new Map<string, LedgerEntry[]>();
    for (const item of filteredEntries) {
      const list = byProject.get(item.projectId) ?? [];
      list.push(item);
      byProject.set(item.projectId, list);
    }

    const q = query.trim().toLowerCase();
    const roles = snapshot.config.resolvedRoles ?? resolveRoleBindings(snapshot.config);
    const byFolder = new Map<string, Schedule[]>();
    for (const task of schedules) {
      if (agentFilter !== "all" && roles[roleFor[agentFilter]].cliId !== task.cliId) continue;
      if (filter === "running" && task.status !== "running") continue;
      if (filter === "needs_human" && !["failed","missed"].includes(task.status)) continue;
      if (q && ![task.name, task.cwd, folders.get(task.cwd)?.name, cliNames[task.cliId], task.cron]
        .join(" ").toLowerCase().includes(q)) continue;
      const list = byFolder.get(task.cwd) ?? [];
      list.push(task);
      byFolder.set(task.cwd, list);
    }
    return Array.from(folders.values())
      .map((proj) => ({
        project: proj,
        scheduled: byFolder.get(proj.cwd) ?? [],
        items: byProject.get(proj.id) ?? []
      }))
      .filter(({ project, items, scheduled }) => {
        if (items.length || scheduled.length) return true;
        if (filter !== "all" || agentFilter !== "all") return false;
        if (q) return project.name.toLowerCase().includes(q) || project.cwd.toLowerCase().includes(q);
        return true;
      });
  }, [folders, schedules, snapshot.config, filteredEntries, filter, agentFilter, query]);

  const filtering = Boolean(query.trim()) || filter !== "all" || agentFilter !== "all";
  function clearFilters() {
    setQuery("");
    setFilter("all");
    onSelectAgentFilter("all");
    search.current?.focus({ preventScroll: true });
  }

  const listRef = useRef<HTMLDivElement>(null);
  const [revealId, setRevealId] = useState<string | null>(null);
  const revealed = useRef<Schedule | undefined>(undefined);
  useLayoutEffect(() => {
    if (!revealSchedule || revealed.current === revealSchedule) return;
    const folder = folders.get(revealSchedule.cwd);
    if (!folder) return;
    revealed.current = revealSchedule;
    setQuery("");
    setFilter("all");
    setCollapsedProjects(current => ({ ...current, [folder.id]: false }));
    setRevealId("schedule-" + revealSchedule.id);
  }, [revealSchedule, folders]);

  function selectRun(id: string) {
    const root = snapshot.activeRuns.find(run => run.id === id)?.conversationId ?? id;
    const entry = entries.find(item => item.id === root || item.detailSource?.id === root);
    if (entry) {
      if (!filteredEntries.includes(entry)) {
        setQuery("");
        setFilter("all");
        onSelectAgentFilter("all");
      }
      setCollapsedProjects(current => current[entry.projectId] ? { ...current, [entry.projectId]: false } : current);
      setRevealId(entry.id);
    }
    onSelect(id);
  }
  useLayoutEffect(() => {
    if (!revealId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-entry-id="${CSS.escape(revealId)}"]`);
    if (row?.offsetParent) row.scrollIntoView({ block: "nearest" });
    setRevealId(null);
  }, [revealId]);

  const toggleProject = (id: string) => {
    setCollapsedProjects((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  function startChat(project?: Pick<ProjectSummary, "id" | "cwd">) {
    if (project) setCollapsedProjects(current => ({ ...current, [project.id]: false }));
    setFilter("all");
    setQuery("");
    onSelectAgentFilter("all");
    onNewChat(project?.cwd);
  }

  return (
    <aside id="studio-sidebar" className="sp-left-pane" inert={collapsed} style={{ "--pane-width": width + "px" } as React.CSSProperties} aria-label={t("项目与任务列表")}>
      <div className="sp-sidebar-content">
        <ModelStatusCard runs={snapshot.activeRuns} config={snapshot.config} ledger={entries} selectedTaskId={selectedId} onSelectRun={selectRun} selected={agentFilter} onSelect={onSelectAgentFilter} />
        <button type="button" className="sp-schedule-entry" aria-haspopup="dialog" onClick={() => onSchedules()}>
          <Icon name="clock" /><span>{t("定时任务")}</span><Icon name="plus" size="sm" />
        </button>
        {schedulesFailed && <button type="button" className="sp-mini-action" onClick={onRetry}>
          {t("定时任务")} · {t("加载失败")} <Icon name="refresh" size="sm" /></button>}
        <div className="sp-left-head">
          <div className="sp-left-title-row">
            <h2>{t("项目")} <span>{groupedProjects.length}</span></h2>
            <button type="button" className="sp-mini-action" onClick={() => startChat()}>
              <Icon name="plus" size="sm" />
              <span>{t("添加项目")}</span>
            </button>
          </div>

          <div className="sp-filter-row" role="group" aria-label={t("任务筛选")}>
            {(
              [
                ["all", t("全部")],
                ["running", t("进行中")],
                ["needs_human", t("需介入")]
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                data-label={label}
                className={`sp-filter-pill ${filter === key ? "is-active" : ""}`}
                onClick={() => setFilter(key)}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="sp-search-box">
            <Icon name="search" size="sm" />
            <input
              ref={search} type="search"
              aria-label={t("搜索项目或任务")}
              placeholder={t("搜索项目或任务")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && <button type="button" className="s-search-clear" aria-label={t("清空搜索")}
              onClick={() => { setQuery(""); search.current?.focus(); }}><Icon name="close" size="sm" /></button>}
          </div>
        </div>

        <div className="sp-task-list" ref={listRef}>
          {groupedProjects.length === 0 ? (
            filtering ? <EmptyState kind="search" title={t("没有匹配的任务")} hint={t("试试其他关键词或清除筛选。")}>
              <button type="button" className="sp-btn-ghost" onClick={clearFilters}>{t("清除筛选")}</button>
            </EmptyState> : <EmptyState kind="task" title={t("还没有项目")} hint={t("添加本地项目，集中查看任务和进度。")}>
              <button type="button" className="sp-btn-ink" onClick={() => startChat()}><Icon name="plus" size="sm" />{t("添加项目")}</button>
            </EmptyState>
          ) : (
            groupedProjects.map(({ project, items, scheduled }) => {
              const isCollapsed = Boolean(collapsedProjects[project.id]);
              return (
                <div key={project.id} className="sp-project-group">
                  <div className="sp-project-head">
                    <button
                      type="button"
                      className="sp-project-toggle"
                      data-selected={project.id === selectedProjectId || undefined}
                      aria-expanded={!isCollapsed}
                      aria-controls={`project-${project.id}`}
                      onClick={event => { event.currentTarget.focus({ preventScroll: true }); toggleProject(project.id); }}
                      data-tip={project.cwd}
                    >
                      <Icon
                        name="chevronDown"
                        size="sm"
                        style={{
                          transform: isCollapsed ? "rotate(-90deg)" : undefined,
                          transition: "transform 140ms ease",
                          color: "var(--ink-3)",
                          flexShrink: 0
                        }}
                      />
                      <span className="sp-project-name">{project.name}</span>
                      <span className="sp-project-count">{items.length + scheduled.length}</span>
                    </button>
                    <button
                      type="button"
                      className="sp-project-add-btn"
                      onClick={() => startChat(project)}
                      data-tip={t("在 {name} 中新建对话", { name: project.name })}
                      aria-label={t("在 {name} 中新建对话", { name: project.name })}
                    >
                      <Icon name="plus" size="sm" />
                    </button>
                  </div>

                  <div className="sp-collapse" data-open={!isCollapsed} inert={isCollapsed} id={`project-${project.id}`}>
                    <div><div className="sp-project-items">
                      {scheduled.map(task => {
                        const label = task.status === "running" ? t("运行中") : !task.enabled ? t("已暂停") :
                          task.status === "failed" ? t("失败") : task.status === "missed" ? t("已错过") :
                          task.cron || t("每 {n} 分钟", { n: task.intervalMinutes! });
                        return <button key={task.id} data-entry-id={"schedule-" + task.id} type="button"
                          className="sp-task-row sp-schedule-row" data-attention={["missed","failed"].includes(task.status)}
                          aria-haspopup="dialog" onClick={() => onSchedules(task.id)}
                          data-tip={task.enabled ? t("下次执行") + " · " + formatDateTimeCompact(task.nextRunAt) : t("已暂停")}>
                          <div className="sp-task-row-body">
                            <div className="sp-task-title-line"><Icon name="clock" size="sm"/>
                              <span className="sp-task-row-title">{task.name}</span>
                            </div>
                            <div className="sp-task-row-meta"><span>{cliNames[task.cliId]} · {t(task.write ? "读写" : "只读")}</span>
                              <span className="s-mono">{label}</span></div>
                          </div>
                        </button>;
                      })}
                      {!items.length && !scheduled.length ? (
                        <div className="sp-project-empty">
                          <span>{filtering ? t("项目内没有匹配的任务") : t("暂无任务")}</span>
                          <button type="button" className="sp-mini-action" onClick={filtering ? clearFilters : () => startChat(project)}>
                            {filtering ? t("清除筛选") : t("新对话")}
                          </button>
                        </div>
                      ) : (
                        items.map((item, index) => {
                          const agent: Agent = item.channel;
                          const brand = AGENT_BRAND[agent];
                          const selected = item.id === selectedId;
                          const running = item.status === "running";
                          const attention = item.needsHuman || item.status === "failed" || item.status === "blocked";
                          return (
                            <button
                              key={item.id}
                              data-entry-id={item.id}
                              type="button"
                              className={`sp-task-row ${selected ? "is-selected" : ""}`}
                              style={{ "--row-delay": Math.min(index, 6) * 16 + "ms" } as React.CSSProperties}
                              aria-current={selected ? "true" : undefined}
                              onClick={() => onSelect(item.id)}
                            >
                              <div className="sp-task-row-body">
                                <div className="sp-task-title-line">
                                  <span className="sp-task-row-title" data-tip={item.summary}>{item.summary}</span>
                                  {(running || unread(item)) && <RunStatusIcon running={running} attention={attention} />}
                                </div>
                                <div className="sp-task-row-meta">
                                  <span className="sp-agent-speaker-tag">
                                    <AgentLogo agent={item.cliId ? cliLogo(item.cliId) : agent} size="sm" />
                                    <span>{item.cliId ? cliNames[item.cliId] : brand.name}</span>
                                  </span>
                                  <span className="s-mono">
                                    {attention
                                      ? t("需介入")
                                      : running
                                        ? t("进行中")
                                        : item.durationMs !== null
                                          ? formatDuration(item.durationMs)
                                          : formatDateTimeCompact(item.timestamp)}
                                  </span>
                                </div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div></div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
};
