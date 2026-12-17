import { cliLogo, cliNames, resolveRoleBindings, roleFor } from "../../server/routing";
import { t } from "../i18n";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ActiveRun, LedgerEntry, StudioConfig } from "../types";
import { AgentLogo, type Agent } from "../ui";
import { formatElapsed } from "../utils/format";

const agents = ["claude", "gemini", "codex"] as const;
// One SVG coordinate system follows the three equal-width model columns.
function RunTracks({ runs }: { runs: ActiveRun[] }) {
  const links = new Set<string>();
  return <svg className="sp-run-tracks" viewBox="0 0 300 58" preserveAspectRatio="none" aria-hidden="true">
    {runs.map(({ from, to }) => {
      const key = from + "-" + to;
      if (links.has(key)) return null;
      links.add(key);
      const x = 50 + agents.indexOf(from) * 100;
      const end = 50 + agents.indexOf(to) * 100;
      const dir = Math.sign(end - x);
      if (!dir) return null;
      const d = Math.abs(end - x) > 100
        ? `M ${x + dir * 21} 21 Q 150 -19 ${end - dir * 21} 21`
        : `M ${x + dir * 29} 36 Q ${(x + end) / 2} ${36 + dir * 9} ${end - dir * 29} 36`;
      return <g key={key}>
        <path d={d} className="sp-channel" />
        <path d={d} className="sp-active-track" pathLength="100" />
      </g>;
    })}
  </svg>;
}

interface Props {
  config: StudioConfig;
  ledger: LedgerEntry[];
  runs: ActiveRun[];
  selected: "all" | Agent;
  selectedTaskId: string | null;
  onSelect: (agent: "all" | Agent) => void;
  onSelectRun: (id: string) => void;
}

export function ModelStatusCard({ config, ledger, runs, selected, selectedTaskId, onSelect, onSelectRun }: Props) {
  const roles = config.resolvedRoles ?? resolveRoleBindings(config);
  const label = (agent: Agent) => cliNames[roles[roleFor[agent]].cliId];
  const [now, setNow] = useState(Date.now);
  const busy = runs.length > 0;
  useEffect(() => {
    if (!busy) return;
    setNow(Date.now());
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [busy]);

  const previous = useRef(runs);
  const [finished, setFinished] = useState<Set<Agent>>(new Set());
  useEffect(() => {
    const completed = previous.current.filter(run => !runs.some(next => next.id === run.id)
      && ledger.some(item => (item.id === (run.conversationId ?? run.id) || item.detailSource?.id === run.id) && item.status === "completed"));
    previous.current = runs;
    if (completed.length) setFinished(new Set(completed.map(run => run.agent)));
  }, [runs, ledger]);
  useEffect(() => {
    if (!finished.size) return;
    const timer = window.setTimeout(() => setFinished(new Set()), 1100);
    return () => window.clearTimeout(timer);
  }, [finished]);

  return <section className="sp-model-card triad-stage" aria-label={t("模型运行状态")}>
    <div className="sp-model-grid" role="group" aria-label={t("按模型筛选任务")}>
      <span className="sp-track-baseline" aria-hidden="true" />
      {busy && <RunTracks runs={runs} />}
      {agents.map(agent => {
        const run = runs.find(item => item.agent === agent || item.to === agent);
        const role = roleFor[agent];
        const disabled = role === "reviewer" && !roles.reviewer.enabled;
        const cliId = run?.cliId || roles[role].cliId;
        const name = cliNames[cliId];
        const state = disabled ? "idle" : run ? "running" : runs.some(item => item.from === agent) ? "thinking"
          : finished.has(agent) ? "done" : "idle";
        const model = run?.model || roles[role].model || name;
        const roleName = t(role === "coordinator" ? "统筹" : role === "reviewer" ? "顾问" : "执行");
        const shared = agents.some(other => other !== agent && label(other) === name);
        return <button type="button" key={agent} className="sp-model-node" data-state={state} data-role={role} data-cli-id={cliId} data-muted={disabled || undefined}
          aria-label={t("筛选 {name} 任务", { name: shared ? roleName + " · " + name : name })} aria-pressed={selected === agent}
          data-tip={roleName + " · " + (disabled ? t("已关闭") : model) + " · " + t(state === "running" ? "运行中" : state === "done" ? "已完成" : state === "thinking" ? "思考" : "待命")}
          onClick={() => onSelect(selected === agent ? "all" : agent)}>
          <span className="sp-node-mark"><AgentLogo agent={cliLogo(cliId)} size="lg" monochrome={state === "idle" && selected !== agent} /></span>
          <span>{name}</span>
        </button>;
      })}
    </div>
    {busy ? <ul className="sp-run-list" aria-label={t("运行中任务")}>{runs.map(run => (
      <li key={run.id}><button type="button" aria-current={selectedTaskId === (run.conversationId ?? run.id) || undefined}
        className="sp-run-row" onClick={() => onSelectRun(run.id)} data-tip={run.summary}
        style={{ "--agent-accent": "var(--triad-beam)" } as CSSProperties}>
        <span className="sp-run-dot" />
        <span className="sp-run-description"><strong>{run.summary}</strong><small>{run.from !== run.to && label(run.from) + " → "}{run.cliId ? cliNames[run.cliId] : label(run.agent)} · {t("运行中")}</small></span>
        <span className="sp-run-time">{formatElapsed(run.startedAt, now)}</span>
      </button></li>
    ))}</ul> : <p className="sp-run-empty"><span className="sp-idle-dot" />{t("当前无运行中任务")}</p>}
  </section>;
}
