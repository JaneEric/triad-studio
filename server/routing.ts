import type { CliStatus, QuotaSnapshot, RoleBindings, RoleSlot, StudioConfig } from "./types.js";

export const DEFAULT_ROLES: RoleBindings = {
  coordinator: { cliId: "agy-gemini" },
  reviewer: { enabled: true, thresholdPercent: 2, reviewMode: "auto", cliId: "agy-claude", onExhausted: "skip" },
  executor: { cliId: "codex", thresholdPercent: 2, fallbackCliIds: ["agy-gemini", "claude-code"] }
};

// The legacy channels are stable role identifiers in existing logs and filters.
export const roleFor = { gemini: "coordinator", claude: "reviewer", codex: "executor" } as const;
export const cliNames: Record<string, string> = {
  "agy-gemini": "Gemini", "agy-claude": "Claude AGY", codex: "Codex", "claude-code": "Claude",
  "gemini-cli": "Gemini CLI", codebuddy: "WorkBuddy", qwen: "Qwen Code", kimi: "Kimi Code",
  copilot: "Copilot", "cursor-agent": "Cursor Agent", opencode: "OpenCode", trae: "Trae CLI", iflow: "iFlow CLI"
};
export function cliLogo(id: string) {
  return id === "agy-gemini" ? "gemini" : id === "agy-claude" ? "claude" : id;
}

type LinkedCli = Pick<CliStatus, "id"> & Partial<CliStatus>;
type Link = string | LinkedCli;
type Links = Iterable<Link> | undefined;
type Config = Partial<StudioConfig>;
type Quota = Partial<{ [K in keyof QuotaSnapshot]: Partial<QuotaSnapshot[K]> }> | null | undefined;

function linkedList(links: Links) {
  return Array.from(links ?? [], (item): LinkedCli => typeof item === "string" ? { id: item } : item)
    .filter(cli => cli.linked !== false && Object.hasOwn(cliNames, cli.id));
}

export function slotFor(config: Config, id: string, slot?: RoleSlot): RoleSlot {
  const legacy = id === "agy-gemini" ? config.gemini : id === "agy-claude" ? config.claude :
    id === "codex" ? config.codex : id === "claude-code" ? config.claudeCode : undefined;
  const override = slot?.cliId === id ? slot : undefined;
  return { cliId: id, model: override?.model || legacy?.model || undefined, effort: override?.effort || legacy?.effort || undefined };
}

export function resolveRoleBindings(config: Config, linkedClis?: Links): RoleBindings {
  const roles = config.roles ?? DEFAULT_ROLES;
  const coordinator = roles.coordinator ?? DEFAULT_ROLES.coordinator;
  const executor = roles.executor ?? DEFAULT_ROLES.executor;
  const reviewer = { ...DEFAULT_ROLES.reviewer, ...roles.reviewer };
  const ids = [...new Set(linkedList(linkedClis).map(c => c.id))];
  // With no links, only the three original providers exist in legacy mode.
  // This also prevents a previously linked custom executor from surviving unlink.
  const available = (id: string) => ids.length ? ids.includes(id) : ["agy-gemini", "agy-claude", "codex"].includes(id);
  const exec = available(executor.cliId) ? executor.cliId :
    ids.find(id => id !== coordinator.cliId && id !== reviewer.cliId) ?? ids.find(id => id !== coordinator.cliId) ?? ids[0] ?? DEFAULT_ROLES.executor.cliId;
  const lead = available(coordinator.cliId) ? coordinator.cliId :
    ids.find(id => id !== exec && id !== reviewer.cliId) ?? ids.find(id => id !== exec) ?? ids[0] ?? DEFAULT_ROLES.coordinator.cliId;
  const fallbackCliIds = [...new Set(executor.fallbackCliIds ?? DEFAULT_ROLES.executor.fallbackCliIds)]
    .filter(id => id !== exec && (!ids.length || available(id)));
  return {
    coordinator: slotFor(config, lead, coordinator),
    reviewer: {
      ...reviewer, ...slotFor(config, reviewer.cliId, reviewer),
      enabled: reviewer.enabled && ids.length !== 1 && available(reviewer.cliId),
      fallbackModel: reviewer.fallbackModel || (reviewer.cliId === "agy-claude" ? config.claude?.fallbackModel : undefined)
    },
    executor: { ...slotFor(config, exec, executor), thresholdPercent: executor.thresholdPercent ?? 2, fallbackCliIds }
  };
}

export function isQuotaError(error: unknown): boolean {
  const message = error && typeof error === "object" ?
    ["code", "message", "error", "status"].map(k => (error as Record<string, unknown>)[k]).join(" ") : String(error ?? "");
  return /\b429\b|too many requests|(?:rate|usage|spending|credit|token)[ _-]?limit|(?:reached|hit) (?:your|the) (?:daily |weekly |monthly )?limit|resource[_ ]exhausted|insufficient[_ ]quota|quota.{0,40}(?:exceed|exhaust|deplet|limit|reached|insufficient)|(?:exceeded|exhausted).{0,30}quota|(?:额度|配额|用量|次数).{0,12}(?:不足|耗尽|用完|上限|超限)|限额|请求过于频繁/i.test(message);
}

export function atQuotaLimit(id: string, quota: Quota, threshold = 2) {
  const pool = id === "claude-code" ? quota?.claudeCode : id === "agy-gemini" ? quota?.gemini : id === "agy-claude" ? quota?.claude :
    id === "codex" ? quota?.codex : undefined;
  if (!pool) return false;
  // No local usage samples is an unknown balance, not a refusal from the CLI.
  if (!pool.error?.startsWith("No rate_limits sample") && isQuotaError(pool.error)) return true;
  const values = id === "codex" ? [quota?.codex?.remainingPercent, quota?.codex?.secondaryRemainingPercent] :
    id === "agy-claude" ? [quota?.claude?.effectiveRemaining, quota?.claude?.fiveHourRemaining, quota?.claude?.weeklyRemaining] :
    id === "claude-code" ? [quota?.claudeCode?.fiveHourRemaining, quota?.claudeCode?.weeklyRemaining] :
    [quota?.gemini?.fiveHourRemaining, quota?.gemini?.weeklyRemaining];
  return values.some(n => typeof n === "number" && Number.isFinite(n) && n <= threshold);
}

interface ExecutionOptions {
  requireWrite: boolean;
  alreadyHandedOff?: boolean;
  excludeCliIds?: Iterable<string>;
  error?: unknown;
  sandboxPolicies?: Record<string, string>;
}

export function pickExecutor(bindings: RoleBindings, quota: Quota, linkedClis: Links, options: ExecutionOptions) {
  const { cliId, fallbackCliIds } = bindings.executor;
  const links = linkedList(linkedClis);
  const excluded = new Set(options.excludeCliIds);
  const usable = (id: string) => !excluded.has(id) && !atQuotaLimit(id, quota, bindings.executor.thresholdPercent) && links.some(c =>
    c.id === id && (!c.state || c.state === "ready") && (!options.requireWrite || c.capabilities?.write !== false));
  if (!isQuotaError(options.error) && (links.length ? usable(cliId) : !excluded.has(cliId) && !atQuotaLimit(cliId, quota, bindings.executor.thresholdPercent))) {
    return { action: "run" as const, cliId };
  }
  const reason = isQuotaError(options.error) || atQuotaLimit(cliId, quota, bindings.executor.thresholdPercent) ? "额度已达阈值" : "不可用";
  const next = !options.alreadyHandedOff && fallbackCliIds.find(id => id !== cliId && usable(id));
  if (!next) return { action: "blocked" as const, cliId, reason };
  // Different CLIs default to distinct write policies unless explicitly known to match.
  const policy = (id: string) => options.sandboxPolicies?.[id] ?? (id.startsWith("agy-") ? "agy" : id);
  const confirm = options.requireWrite && policy(cliId) !== policy(next);
  return { action: confirm ? "confirm" as const : "handoff" as const, cliId: next, from: cliId, reason };
}

export function decideReviewerExhaustion(bindings: RoleBindings, quota: Quota, error?: unknown) {
  const slot = bindings.reviewer;
  if (!slot.enabled) return { action: "skip" as const, reason: "顾问已关闭或未 Link" };
  const blocked = slot.cliId === "agy-claude" && quota?.claude?.guardState === "blocked" &&
    quota.claude.effectiveRemaining == null;
  if (!blocked && !atQuotaLimit(slot.cliId, quota, slot.thresholdPercent) && !isQuotaError(error)) return { action: "run" as const };
  const model = slot.fallbackModel && slot.fallbackModel !== slot.model ? slot.fallbackModel : undefined;
  if (slot.onExhausted === "ask") return { action: "ask" as const, model };
  if (slot.onExhausted === "downgrade" && model) return { action: "downgrade" as const, model };
  return { action: "skip" as const, reason: "顾问额度已达阈值" };
}
