export type AgentId = string;
export type Role = "coordinator" | "reviewer" | "executor";
export type CliState = "not_installed" | "needs_login" | "ready" | "timeout";

export interface CliCapabilities {
  roles: readonly Role[];
  readOnly: boolean;
  write: boolean;
  streamJson: boolean;
  effort: boolean;
}

export interface CliManifest {
  id: AgentId;
  name: string;
  vendor: string;
  tier: 1 | 2;
  bins: readonly string[];
  knownPaths: readonly string[];
  installHint: string;
  loginHint: string;
  /** First terminal command for CLIs that finish login in an interactive session. */
  loginCommand?: string;
  capabilities: CliCapabilities;
  detectAuth(context: {
    home: string;
    signal?: AbortSignal;
    status: (args: string[]) => Promise<boolean>;
  }): Promise<boolean>;
  buildArgs(request: AdapterOptions, platform?: string): string[];
  parseEvent(line: string, stream?: "stdout" | "stderr"): AdapterEvent | null;
}

export interface CliPreference {
  linked?: boolean;
  customPath?: string;
  manualReady?: boolean;
}

export interface CliConfig {
  onboardingCompleted: boolean;
  clis: Record<AgentId, CliPreference>;
}

export interface CliStatus extends Pick<CliManifest, "id" | "name" | "vendor" | "tier" | "capabilities" | "installHint" | "loginHint"> {
  loginCommand: string;
  state: CliState;
  path: string | null;
  version: string | null;
  linked: boolean;
  customPath?: string;
  manualReady: boolean;
}

export interface CliSnapshot {
  clis: CliStatus[];
  onboardingCompleted: boolean;
  scannedAt: string;
}

export interface AdapterOptions {
  prompt: string;
  cwd?: string;
  model?: string;
  effort?: string;
  /** Omitted means read-only. Approval bypass requires an explicit write request. */
  write?: boolean;
  autoApprove?: boolean;
  /** Studio's existing text consumers use this instead of JSONL. */
  plainText?: boolean;
  disableSlashCommands?: boolean;
}

export interface AdapterRunRequest extends AdapterOptions {
  id: AgentId;
  bin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: AdapterEvent) => void;
  onStart?: (pid: number) => void;
  turnId?: string;
}

export interface AdapterEvent {
  type: "text" | "tool" | "result" | "status" | "error";
  text: string;
  /** A full assistant message replaces preceding progress, unlike token deltas. */
  complete?: boolean;
  stream: "stdout" | "stderr";
  raw?: unknown;
}

export interface AdapterRunResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error?: {
    code: "AUTH_REQUIRED" | "TIMEOUT" | "CANCELLED" | "NOT_INSTALLED" | "SPAWN_ERROR" | "EXIT_ERROR";
    message: string;
  };
}
