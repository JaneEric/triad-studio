export type * from "./adapters/types.js";

export interface RoleSlot {
  cliId: string;
  model?: string;
  effort?: string;
}

export interface RoleBindings {
  coordinator: RoleSlot;
  reviewer: RoleSlot & { enabled: boolean; thresholdPercent?: number; reviewMode?: "auto" | "always"; onExhausted: "skip" | "downgrade" | "ask"; fallbackModel?: string };
  executor: RoleSlot & { thresholdPercent?: number; fallbackCliIds: string[] };
}

export interface StudioConfig {
  schemaVersion: 2;
  roles: RoleBindings;
  /** Resolved for display only. Never persisted over the user's preferences. */
  resolvedRoles?: RoleBindings;
  permissions: {
    fullAccess: boolean;
    geminiTurbo: boolean;
    codexAutoApprove: boolean;
    claudeAutoApprove?: boolean;
    codexReadOnly?: boolean;
  };
  gemini: {
    model: string;
    effort: string;
  };
  claude: {
    model: string;
    effort: string;
    defaultModel: string;
    heavyModel: string;
    fallbackModel: string;
    warnThresholdPercent: number;
    blockThresholdPercent: number;
    maxTimeoutSeconds: number;
  };
  codex: {
    model: string;
    effort: string;
  };
  claudeCode: { model: string; effort: string; readOnly: boolean };
  quotaCacheTtlSeconds: number;
  studioPort: number;
  observatoryUrl: string;
}

export interface ModelOption {
  value: string;
  label: string;
  efforts: string[];
}

export interface ModelsCatalog {
  fetchedAt: string;
  codexCliVersion: string | null;
  latestCodexModel: string | null;
  gemini: ModelOption[];
  claude: ModelOption[];
  codex: ModelOption[];
}

export const EFFORT_ORDER = ["low", "medium", "high", "xhigh", "max", "ultra"];

export const CLAUDE_CODE_MODELS: ModelOption[] = [
  { value: "sonnet", label: "Sonnet", efforts: ["low", "medium", "high"] },
  { value: "opus", label: "Opus", efforts: ["low", "medium", "high", "xhigh", "max"] },
  { value: "haiku", label: "Haiku", efforts: [] }
];

// The composer and the intervention validator must offer the same model IDs.
// Never pass Antigravity slugs to unrelated, independently installed CLIs.
export function modelsForCli(id: string, catalog: ModelsCatalog | undefined, config: StudioConfig): ModelOption[] {
  const options = id === "codex" ? catalog?.codex : id === "agy-gemini" ? catalog?.gemini :
    id === "agy-claude" ? catalog?.claude : id === "claude-code" ? CLAUDE_CODE_MODELS : undefined;
  const models = [...(options ?? [])];
  for (const slot of Object.values(config.roles ?? {}) as RoleSlot[]) {
    if (slot.cliId !== id || !slot.model || models.some(model => model.value === slot.model)) continue;
    models.push({ value: slot.model, label: slot.model, efforts: slot.effort ? [slot.effort] : [] });
  }
  return models.map(model => ({ ...model, efforts: EFFORT_ORDER.filter(level => model.efforts.includes(level)) }));
}

export interface QuotaSnapshot {
  claudeCode?: QuotaSnapshot["gemini"] & { sampledAt: string | null };
  sampledAt: string;
  fromCache: boolean;
  gemini: {
    ok: boolean;
    fiveHourRemaining: number | null;
    fiveHourResetsAt: string | null;
    weeklyRemaining: number | null;
    weeklyResetsAt: string | null;
    error: string | null;
  };
  claude: {
    ok: boolean;
    fiveHourRemaining: number | null;
    fiveHourResetsAt: string | null;
    weeklyRemaining: number | null;
    weeklyResetsAt: string | null;
    effectiveRemaining: number | null;
    guardState: "open" | "warn" | "blocked" | "unknown";
    warnThresholdPercent: number;
    blockThresholdPercent: number;
    error: string | null;
  };
  codex: {
    ok: boolean;
    remainingPercent: number | null;
    usedPercent: number | null;
    windowMinutes: number | null;
    resetsAt: string | null;
    secondaryRemainingPercent: number | null;
    secondaryWindowMinutes: number | null;
    planType: string | null;
    creditsBalance: number | null;
    sampledAt: string | null;
    sourceFile: string | null;
    error: string | null;
  };
}

export interface ActiveRun {
  runToken?: string;
  cliId?: string;
  conversationId?: string;
  studioTurnId?: string;
  id: string;
  agent: "gemini" | "codex" | "claude";
  from: "gemini" | "codex" | "claude";
  to: "gemini" | "codex" | "claude";
  domain: string;
  model: string;
  summary: string;
  cwd: string;
  startedAt: string;
  source: "codex-job" | "tri-body-active" | "simulation";
}

export interface ProjectSummary {
  id: string;
  name: string;
  cwd: string;
  status: "needs_human" | "running" | "completed" | "idle";
  counts: {
    total: number;
    running: number;
    needsHuman: number;
    completed: number;
  };
  lastActivityAt: string | null;
  custom?: boolean;
}

export interface LedgerEntry {
  failedExecutionRounds?: number;
  failedCodexRounds?: number;
  missingReport?: boolean;
  cliId?: string;
  studioTurnId?: string;
  participants?: ActiveRun["agent"][];
  runningCodexIds?: string[];
  legacyReadStamp?: string;
  id: string;
  timestamp: string;
  from: "gemini" | "codex" | "claude";
  to: "gemini" | "codex" | "claude";
  channel: "gemini" | "codex" | "claude";
  domain: string;
  kind: string;
  model: string;
  status: "queued" | "running" | "completed" | "failed" | "blocked" | "cancelled";
  needsHuman: boolean;
  projectId: string;
  projectName: string;
  summary: string;
  cwd: string;
  durationMs: number | null;
  quotaRemaining: number | null;
  guardNote: string | null;
  detailSource: { type: "codex-job" | "consult" | "event"; id: string; path?: string } | null;
  simulated?: boolean;
}

export interface StudioSnapshot {
  generatedAt: string;
  config: StudioConfig;
  quota: QuotaSnapshot;
  projects: ProjectSummary[];
  activeRuns: ActiveRun[];
  ledger: LedgerEntry[];
  stats: {
    totalDispatches: number;
    codexRuns: number;
    claudeConsults: number;
    blockedConsults: number;
    activeCodex: number;
    activeClaude: number;
  };
  simulationActive: boolean;
}

export interface AttachmentRef {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "audio" | "file";
  path: string;
  url: string;
  durationSeconds?: number;
}

export interface GuardAction {
  skipReviewer?: boolean;
  downgradeReviewer?: boolean;
  handoffCliId?: string;
}

export interface TurnPlan {
  priority?: "normal" | "high";
  route: "claude" | "codex" | "review_then_code";
  question: string;
  domain?: string;
  heavy?: boolean;
  reason: string;
  instructions: string;
  summary: string;
  jobId?: string;
  write: boolean;
}

export interface TurnOverride {
  executorCliId?: string;
  model?: string;
  effort?: string;
  skipReviewer?: boolean;
}

export interface InterventionRecord {
  override?: TurnOverride;
  bindings?: RoleBindings;
  readOnly?: boolean;
  handoffCliId?: string;
  skipReviewer?: boolean;
  downgraded?: boolean;
  pending?: { plan: TurnPlan; actions: GuardAction; policies?: string };
  notices?: Array<{ ts: string; agent: "codex" | "claude"; title: string; message: string; cliId: string }>;
  tools?: Array<{ ts: string; agent: "codex" | "claude"; text: string; cliId: string }>;
  partial?: string;
  executionOutput?: string;
  executionModel?: string;
  id: string;
  ts: string;
  target: "gemini" | "note" | "codex" | "claude";
  text: string;
  attachments?: AttachmentRef[];
  routedTo?: "direct" | "codex" | "claude";
  geminiReply?: string;
  geminiModel?: string;
  restarted?: boolean;
  geminiTs?: string;
  consultTs?: string;
  dispatchTs?: string;
  acceptance?: { ts: string; text: string; model: string };
  linkedJobId?: string;
  exhaustedJobId?: string;
  linkedConsultId?: string;
  queued?: boolean;
  ownerPid?: number;
  replyMarkdown?: string;
  model?: string;
  status?: "running" | "completed" | "blocked" | "failed" | "cancelled";
  resultTs?: string;
  error?: string;
}

export type StreamBlock = { ts?: string; worker?: string; cliId?: string } & (
  | {
      id: string;
      type: "brief";
      agent: "gemini" | "claude" | "codex";
      title: string;
      tags: Array<{ label: string; value: string }>;
      body: string;
    }
  | {
      id: string;
      type: "commentary";
      agent: "gemini" | "claude" | "codex";
      title: string;
      text: string;
      live?: boolean;
    }
  | {
      id: string;
      type: "command";
      command: string;
      cwd?: string;
      exitCode: number;
      durationText?: string;
      output: string;
    }
  | {
      id: string;
      type: "diff_group";
      files: Array<{
        path: string;
        added: number;
        removed: number;
        hunks: string;
      }>;
    }
  | {
      id: string;
      type: "guard_notice";
      agent?: "gemini" | "claude" | "codex";
      code: number;
      title: string;
      message: string;
      interventionId?: string;
      actions?: GuardAction;
      reviewFirst?: boolean;
    }
  | {
      id: string;
      type: "final_markdown";
      agent: "gemini" | "claude" | "codex";
      model: string;
      markdown: string;
      live?: boolean;
    }
  | { id: string; type: "user_message"; override?: TurnOverride; text: string; target: InterventionRecord["target"]; attachments?: AttachmentRef[]; ts: string }
);

export interface ScheduleSpec {
  name: string;
  cliId: string;
  cwd: string;
  prompt: string;
  cron?: string;
  intervalMinutes?: number;
  write: boolean;
  enabled: boolean;
}

export interface Schedule extends ScheduleSpec {
  id: string;
  nextRunAt: string;
  status: "idle" | "running" | "missed" | "completed" | "failed";
  consecutiveFailures: number;
  lastRunAt?: string;
  lastTaskId?: string;
  lastError?: string;
}

export interface ExtensionEntry {
  source: "Gemini" | "Codex" | "Claude" | "Agents";
  name: string;
  command?: string;
}

export interface ExtensionsSnapshot {
  skills: ExtensionEntry[];
  mcp: ExtensionEntry[];
}

export interface Diagnostics {
  os: { platform: string; major: number };
  nodeVersion: string | null;
  studioVersion: string | null;
  clis: { id: string; state: string; version: string | null }[];
  roles: Record<"coordinator" | "reviewer" | "executor", { cliId: string; model: string }>;
  errors: { type: string; code: string }[];
}
