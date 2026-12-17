export type { CliPreference, CliSnapshot, CliState, CliStatus } from "../server/adapters/types";

export type { TurnOverride, StudioConfig, RoleBindings, RoleSlot, ActiveRun, LedgerEntry } from "../server/types";
import type { StudioConfig, ActiveRun, LedgerEntry } from "../server/types";

export type { ModelOption, ModelsCatalog } from "../server/types";
export { modelsForCli } from "../server/types";

export type { QuotaSnapshot } from "../server/types";
import type { QuotaSnapshot } from "../server/types";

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

export interface EntryDetail {
  ok: boolean;
  title: string;
  meta: Record<string, unknown>;
  body: string;
  filePath?: string;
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


export type { Schedule, ScheduleSpec, Diagnostics, ExtensionEntry, ExtensionsSnapshot } from "../server/types";
export type StudioTool = "schedules" | "extensions" | "feedback";
