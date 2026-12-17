import type { QuotaSnapshot } from "./types.js";

type Window = { remaining: number; reset: number | null; sampled: number };
type Bucket = "five_hour" | "seven_day";
const buckets = ["five_hour", "seven_day"] as const;
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? v as Record<string, unknown> : {};

// Only consume metadata emitted by Claude Code itself. Never parse model text,
// inspect OAuth tokens, poll a private endpoint or send a prompt to get quota.
export class ClaudeCodeUsage {
  private windows: Partial<Record<Bucket, Window>> = {};

  clear() { this.windows = {}; }

  observe(event: unknown, now = Date.now()) {
    const raw = object(event);
    if (raw.type !== "rate_limit_event") return;
    const info = object(raw.rate_limit_info);
    const unified = object(info.unifiedWindows);
    for (const key of buckets) {
      const single = info.rateLimitType === key;
      const window = object(unified[key]);
      const fraction = single && info.status === "rejected" ? 1 :
        window.utilization ?? (single ? info.utilization : undefined);
      if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      const seconds = window.resetsAt ?? (single ? info.resetsAt : null);
      const reset = typeof seconds === "number" && Number.isSafeInteger(seconds) &&
        seconds > 0 && seconds < 1e11 ? seconds * 1000 : null;
      if (reset !== null && reset <= now) continue;
      this.windows[key] = { remaining: Math.round(10000 * (1 - fraction)) / 100, reset, sampled: now };
    }
  }

  snapshot(now = Date.now()): NonNullable<QuotaSnapshot["claudeCode"]> {
    const [short, week] = buckets.map(key => {
      const entry = this.windows[key];
      if (!entry || now - entry.sampled >= 30 * 60_000 || (entry.reset && now >= entry.reset)) return;
      return entry;
    });
    const sampled = Math.max(short?.sampled ?? 0, week?.sampled ?? 0);
    return {
      ok: !!(short || week), sampledAt: sampled ? new Date(sampled).toISOString() : null,
      fiveHourRemaining: short?.remaining ?? null, weeklyRemaining: week?.remaining ?? null,
      fiveHourResetsAt: short?.reset ? new Date(short.reset).toISOString() : null,
      weeklyResetsAt: week?.reset ? new Date(week.reset).toISOString() : null, error: null
    };
  }
}

export const claudeCodeUsage = new ClaudeCodeUsage();
