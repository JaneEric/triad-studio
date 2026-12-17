import { t, locale } from "../i18n";
import { CountUp } from '../ui/motion/ReactBitsMotion';
import type { ActiveRun, StudioConfig, QuotaSnapshot } from "../types";
import { cliLogo, cliNames, resolveRoleBindings, roleFor } from "../../server/routing";
import { AgentLogo } from "../ui/brand/AgentLogo";
import type { Agent } from "../ui/domain/AgentGlyph";

interface InlineQuotaStripProps {
  quota?: QuotaSnapshot;
  config?: StudioConfig;
  runs?: ActiveRun[];
  refreshing: boolean;
  onRefresh: () => void;
}

interface QuotaWindow {
  label: string;
  minutes: number | null;
  value: number | null;
  resetsAt?: string | null;
}

function quotaWindow(minutes: number | null, percent?: number | null, resetsAt?: string | null): QuotaWindow {
  const label = minutes === 300 ? "5h" : minutes === 10080 ? "7d" : minutes ? t("{minutes} 分钟窗口", { minutes }) : t("总额度");
  const value = typeof percent === "number" && Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null;
  return { label, minutes, value, resetsAt };
}

type Source = Agent | "claudeCode";
function windowsFor(agent: Source, quota?: QuotaSnapshot): QuotaWindow[] {
  if (agent === "codex") {
    const pool = quota?.codex;
    return [
      quotaWindow(pool?.windowMinutes ?? null, pool?.remainingPercent, pool?.resetsAt),
      quotaWindow(pool?.secondaryWindowMinutes ?? null, pool?.secondaryRemainingPercent)
    ];
  }
  const pool = quota?.[agent];
  return [
    quotaWindow(300, pool?.fiveHourRemaining, pool?.fiveHourResetsAt),
    quotaWindow(10080, pool?.weeklyRemaining, pool?.weeklyResetsAt)
  ];
}

function describeWindow(pool: QuotaWindow) {
  const reset = pool.resetsAt && new Date(pool.resetsAt);
  const time = pool.resetsAt && /\sCST$/i.test(pool.resetsAt) ? pool.resetsAt : reset && Number.isFinite(reset.getTime()) ? reset.toLocaleString(locale()) : t("未提供");
  return t("{period} 剩余 {value}", { period: pool.label, value: pool.value === null ? t("未知") : Math.round(pool.value) + "%" })
    + " · " + t("重置时间 {time}", { time });
}

const RING_SIZE = 28;
const percent = (n?: number | null) => n == null ? "—" : Math.round(n) + "%";

export function ClaudeQuotaSources({ quota, linked, manage }: {
  quota?: QuotaSnapshot; linked: string[]; manage: (id: string) => void;
}) {
  return <div className="sp-quota-sources">
    <div className="sp-source-line"><span>{t("剩余额度")}</span><span>5H</span><span>Total</span></div>
    {(["claude", "claudeCode"] as const).map(key => {
      const id = key === "claude" ? "agy-claude" : "claude-code";
      const name = cliNames[id];
      const pool = quota?.[key];
      return <button type="button" key={id} className="sp-source-line" onClick={() => manage(id)}>
        <span><AgentLogo agent={id} size="sm"/>{name}</span>
        <b>{percent(pool?.fiveHourRemaining)}</b><b>{percent(pool?.weeklyRemaining)}</b>
        <small>{t(linked.includes(id) ? "已连接" : "未连接")} ↗</small>
      </button>;
    })}
    <p className="sp-access-hint">{t("用量来自 Claude Code 最近一次上报，未上报的窗口显示为 —。")}
      {quota?.claudeCode?.sampledAt && " · " + new Date(quota.claudeCode.sampledAt).toLocaleTimeString(locale())}</p>
  </div>;
}

const quotaSources: Record<string, Source> = {
  "agy-gemini": "gemini", "agy-claude": "claude", "claude-code": "claudeCode", codex: "codex"
};

export function InlineQuotaStrip({ quota, config, runs, refreshing, onRefresh }: InlineQuotaStripProps) {
  const roles = config?.resolvedRoles ?? resolveRoleBindings(config ?? {});
  return <div className="sp-quota-rings" role="group" aria-label={t("模型剩余额度")} aria-busy={refreshing}>
    <div className="sp-quota-key" aria-hidden="true"><span>5H</span><span>Total</span></div>
    {(["gemini", "claude", "codex"] as const).map(channel => {
      const role = roleFor[channel];
      const run = runs?.find(item => item.agent === channel || item.to === channel);
      const id = run?.cliId || roles[role].cliId;
      const name = cliNames[id] ?? id;
      const agent = quotaSources[id];
      const windows = agent ? windowsFor(agent, quota) : [];
      const roleLabel = t(role === "coordinator" ? "统筹" : role === "reviewer" ? "顾问" : "执行");
      const short = windows.find(w => w.minutes === 300) ?? quotaWindow(300);
      const total = windows.find(w => w.minutes !== 300 && w.value !== null) ?? quotaWindow(null);
      const unlimited = agent === "codex" && short.value === null && !quota?.codex?.error &&
        (total.value !== null || quota?.codex?.planType?.toLowerCase() === "pro");
      const shortLabel = unlimited ? "∞" : percent(short.value);
      const source = agent === "claudeCode" ? "Claude · Claude Code" : agent === "claude" ? "Claude AGY · Antigravity" :
        agent === "gemini" ? t("Antigravity Gemini 额度") : agent === "codex" ? t("Codex 本地会话配额") : name;
      const action = refreshing ? t("正在刷新额度") : t("点击刷新额度");
      const title = [roleLabel + " · " + source, unlimited ? "5H · ∞" : "5H · " + describeWindow(short), "Total · " + describeWindow(total),
        agent === "claudeCode" && t("用量来自 Claude Code 最近一次上报，未上报的窗口显示为 —。"),
        agent && quota?.[agent]?.error, action].filter(Boolean).join("\n");
      const values = [short.value, total.value];
      return <button key={role} data-cli-id={id} data-role={role} type="button" className="sp-quota-ring-btn" onClick={refreshing ? undefined : onRefresh}
        disabled={!quota} aria-disabled={refreshing || !quota} data-tip={title}
        aria-label={roleLabel + " · " + name + " 5H " + shortLabel + " · Total " + percent(total.value) + " · " + action}>
        <span className="sp-quota-ring-wrap" data-infinite={unlimited || undefined} aria-hidden="true">
          <svg width={RING_SIZE} height={RING_SIZE} viewBox="0 0 28 28" className="sp-quota-ring-svg" fill="none">
            {values.map((value,i) => <g key={i} transform="rotate(-90 14 14)" strokeWidth="1.8">
              <circle cx="14" cy="14" r={13-i*3} stroke="var(--quota-track)" />
              {value !== null && value > 0 && <circle cx="14" cy="14" r={13-i*3} pathLength="100"
                className="sp-quota-ring-arc" strokeLinecap="round" stroke={i && agent !== "codex" ? "var(--text-2)" : "var(--triad-beam)"}
                strokeDasharray="100" strokeDashoffset={100-value} />}
            </g>)}
          </svg>
          <span className="sp-quota-ring-logo"><AgentLogo agent={cliLogo(id)} size="sm" monochrome={false} /></span>
        </span>
        <span className="sp-quota-pair" aria-hidden="true">{values.map((n,i) => n === null ?
          <span key={i} className="sp-quota-ring-val" data-unlimited={!i && unlimited || undefined}>{i ? "—" : shortLabel}</span> :
          <CountUp key={i} className="sp-quota-ring-val" value={Math.round(n)} suffix="%" duration={300}/>)}</span>
      </button>;
    })}
  </div>;
}
