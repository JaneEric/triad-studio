import React, { useEffect, useRef, useState } from "react";
import type { QuotaSnapshot } from "../types";
import { AGENT_BRAND, AgentLogo, CountUp, Icon, type Agent } from "../ui";
import { formatResetCountdown, formatTimeShort } from "../utils/format";

interface QuotaPopoverProps {
  quota: QuotaSnapshot;
  onRefresh: () => void;
  refreshing: boolean;
}

function cleanReset(iso: string | null | undefined, fallback: string): string {
  if (!iso) return fallback;
  return formatResetCountdown(iso).replace(/\s*后重置$/, "");
}

export const QuotaPopover: React.FC<QuotaPopoverProps> = ({ quota, onRefresh, refreshing }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const g5 = quota.gemini.fiveHourRemaining;
  const g7 = quota.gemini.weeklyRemaining;
  const c5 = quota.claude.fiveHourRemaining;
  const c7 = quota.claude.weeklyRemaining;
  const cGuard = quota.claude.blockThresholdPercent;
  const x7 = quota.codex.remainingPercent;
  const x5 = quota.codex.secondaryRemainingPercent;

  const claudeLow = typeof quota.claude.effectiveRemaining === "number" && quota.claude.effectiveRemaining < cGuard;

  const pools: Array<{
    agent: Agent;
    fiveHour: { pct: number | null; reset: string };
    total: { pct: number | null; reset: string };
    guard?: number;
  }> = [
    {
      agent: "gemini",
      fiveHour: { pct: g5, reset: cleanReset(quota.gemini.fiveHourResetsAt, "5h 窗口") },
      total: { pct: g7, reset: cleanReset(quota.gemini.weeklyResetsAt, "7d 总额度") }
    },
    {
      agent: "claude",
      fiveHour: { pct: c5, reset: cleanReset(quota.claude.fiveHourResetsAt, "5h 窗口") },
      total: { pct: c7, reset: cleanReset(quota.claude.weeklyResetsAt, "7d 总额度") },
      guard: cGuard
    },
    {
      agent: "codex",
      fiveHour: {
        pct: x5,
        reset: quota.codex.secondaryWindowMinutes ? `${Math.round(quota.codex.secondaryWindowMinutes / 60)}h 窗口` : "无独立 5h 限额"
      },
      total: { pct: x7, reset: cleanReset(quota.codex.resetsAt, "7d 总额度") }
    }
  ];

  return (
    <div ref={wrapRef} className="sp-quota-popover-wrap">
      <button
        type="button"
        className={`sp-quota-trigger ${open ? "is-open" : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-tip="查看 5h 额度与 7d 总额度"
      >
        <span className="sp-quota-chip">
          <AgentLogo agent="gemini" size="sm" />
          <CountUp value={g5 ?? g7} suffix="%" />
        </span>
        <span className="sp-quota-sep" />
        <span className="sp-quota-chip" style={claudeLow ? { color: "var(--err)" } : undefined}>
          <AgentLogo agent="claude" size="sm" />
          <CountUp value={c5 ?? c7} suffix="%" />
        </span>
        <span className="sp-quota-sep" />
        <span className="sp-quota-chip">
          <AgentLogo agent="codex" size="sm" />
          <CountUp value={x7} suffix="%" />
        </span>
      </button>

      {open && (
        <div className="sp-quota-panel" role="dialog" aria-label="模型额度面板">
          <div className="sp-quota-panel-head">
            <span className="s-h3">额度概览</span>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="s-caption s-tertiary s-mono">
                {formatTimeShort(quota.sampledAt)}
              </span>
              <button
                type="button"
                className="sp-btn-ghost"
                onClick={onRefresh}
                disabled={refreshing}
              >
                <Icon name="refresh" size="sm" />
                <span>刷新额度</span>
              </button>
            </div>
          </div>

          <div className="sp-quota-panel-body">
            {pools.map((pool) => {
              const brand = AGENT_BRAND[pool.agent];
              return (
                <div key={pool.agent} className="sp-qp-card">
                  <div className="sp-qp-title">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                      <AgentLogo agent={pool.agent} size="sm" />
                      <span className="sp-model-name">{brand.name}</span>
                    </span>
                    {typeof pool.guard === "number" && (
                      <span className="s-caption s-tertiary s-mono">守门 {pool.guard}%</span>
                    )}
                  </div>

                  {/* 5h Window */}
                  <div className="sp-qp-metric">
                    <div className="sp-qp-metric-top">
                      <span className="s-caption s-muted">5h 额度</span>
                      <span className="s-caption s-mono">
                        <strong>{typeof pool.fiveHour.pct === "number" ? `${pool.fiveHour.pct}%` : "—"}</strong>
                        <span className="s-tertiary"> · {pool.fiveHour.reset}</span>
                      </span>
                    </div>
                    <div className="sp-quota-bar">
                      <div
                        className="sp-quota-fill"
                        style={{
                          width: `${typeof pool.fiveHour.pct === "number" ? Math.max(0, Math.min(100, pool.fiveHour.pct)) : 0}%`,
                          background: typeof pool.guard === "number" && pool.fiveHour.pct !== null && pool.fiveHour.pct < pool.guard ? "var(--err)" : "var(--ink)"
                        }}
                      />
                      {typeof pool.guard === "number" && (
                        <span className="sp-quota-tick" style={{ left: `${pool.guard}%` }} />
                      )}
                    </div>
                  </div>

                  {/* 7d Total Window */}
                  <div className="sp-qp-metric">
                    <div className="sp-qp-metric-top">
                      <span className="s-caption s-muted">7d 总额度</span>
                      <span className="s-caption s-mono">
                        <strong>{typeof pool.total.pct === "number" ? `${pool.total.pct}%` : "—"}</strong>
                        <span className="s-tertiary"> · {pool.total.reset}</span>
                      </span>
                    </div>
                    <div className="sp-quota-bar">
                      <div
                        className="sp-quota-fill"
                        style={{
                          width: `${typeof pool.total.pct === "number" ? Math.max(0, Math.min(100, pool.total.pct)) : 0}%`,
                          background: typeof pool.guard === "number" && pool.total.pct !== null && pool.total.pct < pool.guard ? "var(--err)" : "var(--quota-secondary)"
                        }}
                      />
                      {typeof pool.guard === "number" && (
                        <span className="sp-quota-tick" style={{ left: `${pool.guard}%` }} />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
