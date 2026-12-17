import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLI_REGISTRY } from "./adapters/registry.js";
import { DEFAULT_ROLES } from "./routing.js";
import { CLAUDE_CODE_MODELS } from "./types.js";
import type { CliConfig, CliPreference, RoleBindings, RoleSlot, StudioConfig } from "./types.js";

const configPath = (home: string, file: string) => path.join(home, ".triad-studio", file);
export const CONFIG_PATH = configPath(os.homedir(), "config.json");

export function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  !!value && typeof value === "object" && !Array.isArray(value);

function readJson(file: string): JsonObject | undefined {
  try {
    const data: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isObject(data)) return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    // An I/O error isn't corruption. Never replace a file we couldn't read.
    if (!(error instanceof SyntaxError)) throw error;
  }
  let stamp = Date.now();
  while (fs.existsSync(file + ".corrupt." + stamp)) stamp++;
  fs.renameSync(file, file + ".corrupt." + stamp);
}

// Nested objects inherit new defaults. Lists (especially fallback order) belong
// to the user as a unit, including a deliberately empty list.
function layer(base: JsonObject, local: JsonObject): JsonObject {
  const result = { ...base };
  for (const [key, value] of Object.entries(local)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    const previous = base[key];
    if (isObject(previous)) {
      if (isObject(value)) result[key] = layer(previous, value);
    } else if (previous === undefined || (Array.isArray(previous) ? Array.isArray(value) : typeof previous === typeof value)) {
      result[key] = value;
    }
  }
  return result;
}

export const DEFAULT_CONFIG: StudioConfig = {
  schemaVersion: 2,
  roles: DEFAULT_ROLES,
  permissions: {
    fullAccess: false,
    geminiTurbo: false,
    codexAutoApprove: false
  },
  gemini: {
    model: "gemini-4-neon",
    effort: "high"
  },
  claude: {
    model: "claude-opus-5-5",
    effort: "medium",
    defaultModel: "claude-opus-5-5-medium",
    heavyModel: "claude-opus-5-5-high",
    fallbackModel: "claude-sonnet-5-5-medium",
    warnThresholdPercent: 35,
    blockThresholdPercent: 15,
    maxTimeoutSeconds: 180
  },
  codex: {
    model: "gpt-6.3-astra",
    effort: "xhigh"
  },
  claudeCode: { model: "", effort: "", readOnly: false },
  quotaCacheTtlSeconds: 90,
  studioPort: 4325,
  observatoryUrl: "http://127.0.0.1:4320"
};

const validCli = (id: unknown): id is string => CLI_REGISTRY.some(cli => cli.id === id);
const option = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,159}$/.test(value.trim())
  ? value.trim() : undefined;

function mergeRoles(current: RoleBindings, patch?: Partial<RoleBindings>): RoleBindings {
  const slot = (old: RoleSlot, next?: RoleSlot) => {
    const cliId = validCli(next?.cliId) ? next.cliId : old.cliId;
    const base = old.cliId === cliId ? old : undefined;
    const model = option(next?.model ?? base?.model);
    const effort = option(next?.effort ?? base?.effort);
    return { cliId, ...(model && { model }), ...(effort && { effort }) };
  };
  const reviewer = slot(current.reviewer, patch?.reviewer);
  const executor = slot(current.executor, patch?.executor);
  const fallbackModel = option(patch?.reviewer?.fallbackModel ??
    (reviewer.cliId === current.reviewer.cliId ? current.reviewer.fallbackModel : undefined));
  const policy = patch?.reviewer?.onExhausted;
  const fallbacks = patch?.executor?.fallbackCliIds;
  const threshold = (value?: number, previous = 2) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100 ? value : previous;
  const mode = patch?.reviewer?.reviewMode;
  return {
    coordinator: slot(current.coordinator, patch?.coordinator),
    reviewer: { ...reviewer,
      thresholdPercent: threshold(patch?.reviewer?.thresholdPercent, current.reviewer.thresholdPercent),
      reviewMode: mode === "always" || mode === "auto" ? mode : current.reviewer.reviewMode ?? "auto",
      enabled: typeof patch?.reviewer?.enabled === "boolean" ? patch.reviewer.enabled : current.reviewer.enabled,
      onExhausted: policy === "ask" || policy === "skip" || policy === "downgrade" ? policy : current.reviewer.onExhausted,
      ...(fallbackModel && { fallbackModel }) },
    executor: { ...executor, thresholdPercent: threshold(patch?.executor?.thresholdPercent, current.executor.thresholdPercent),
      fallbackCliIds: [...new Set(Array.isArray(fallbacks) ?
      fallbacks.filter(validCli) : current.executor.fallbackCliIds)].filter(id => id !== executor.cliId) }
  };
}

function preferences(input: Partial<CliConfig>): CliConfig {
  const clis: Record<string, CliPreference> = {};
  for (const { id } of CLI_REGISTRY) {
    const entry = input.clis?.[id];
    if (!entry || typeof entry !== "object") continue;
    clis[id] = {
      ...(typeof entry.linked === "boolean" && { linked: entry.linked }),
      ...(typeof entry.manualReady === "boolean" && { manualReady: entry.manualReady }),
      ...(typeof entry.customPath === "string" && entry.customPath.trim() && { customPath: entry.customPath.trim() })
    };
  }
  return { onboardingCompleted: input.onboardingCompleted === true, clis };
}

export function readCliConfig(home = os.homedir()): CliConfig {
  return preferences(readJson(configPath(home, "clis.json")) ?? {});
}

export function saveCliConfig(patch: Partial<CliConfig>, home = os.homedir()): CliConfig {
  const current = readCliConfig(home);
  const clis = { ...current.clis };
  for (const { id } of CLI_REGISTRY) {
    if (patch.clis?.[id]) clis[id] = { ...clis[id], ...patch.clis[id] };
  }
  const config = preferences({ ...current, ...patch, clis });
  writeJson(configPath(home, "clis.json"), config);
  return config;
}

export function migrateV1ToV2(input: JsonObject): StudioConfig {
  const { resolvedRoles, clis, onboardingCompleted, roles, ...local } = input;
  const merged = layer(structuredClone({ ...DEFAULT_CONFIG }), local);
  return {
    ...merged,
    schemaVersion: 2,
    roles: mergeRoles(DEFAULT_CONFIG.roles, isObject(roles) ? roles : undefined)
  } as StudioConfig;
}

export function readConfig(home = os.homedir()): StudioConfig {
  const file = configPath(home, "config.json");
  const raw = readJson(file) ?? {};
  const config = migrateV1ToV2(raw);
  if (raw.schemaVersion === undefined || raw.schemaVersion === 1) {
    // Some v1 installations stored preferences inline. Existing per-CLI
    // choices win, even after an interruption between these two renames.
    if (isObject(raw.clis)) {
      const cliFile = configPath(home, "clis.json");
      const combined = layer({ clis: raw.clis, onboardingCompleted: raw.onboardingCompleted }, readJson(cliFile) ?? {});
      writeJson(cliFile, preferences(combined));
    }
    writeJson(file, config);
  }
  return config;
}

export function saveConfig(input: Partial<StudioConfig>, home = os.homedir()): StudioConfig {
  const current = readConfig(home);
  // Older installations used one override for all three agents.
  const previous = current.permissions;
  const requested = input.permissions;
  const flag = (next: unknown, fallback: boolean) => typeof next === "boolean" ? next : fallback;
  const geminiTurbo = flag(requested?.geminiTurbo, previous.fullAccess || previous.geminiTurbo);
  const claudeAutoApprove = flag(requested?.claudeAutoApprove, previous.claudeAutoApprove ?? previous.fullAccess);
  const codexReadOnly = flag(requested?.codexReadOnly, previous.codexReadOnly === true);
  const codexAutoApprove = !codexReadOnly && flag(requested?.codexAutoApprove, previous.fullAccess || previous.codexAutoApprove);

  const geminiModel = input.gemini?.model?.trim() || current.gemini.model;
  const geminiEffort = input.gemini?.effort?.trim() || current.gemini.effort;
  const claudeModel = input.claude?.model?.trim() || current.claude.model;
  const claudeEffort = input.claude?.effort?.trim() || current.claude.effort;
  const codexModel = input.codex?.model?.trim() || current.codex.model;
  const codexEffort = input.codex?.effort?.trim() || current.codex.effort;

  const native = input.claudeCode;
  const nativeModel = CLAUDE_CODE_MODELS.find(m => m.value === (native?.model ?? current.claudeCode.model));
  const nativeEffort = native?.effort ?? current.claudeCode.effort;
  const next: StudioConfig = {
    ...current,
    roles: mergeRoles(current.roles, input.roles),
    permissions: !requested ? previous : {
      ...previous,
      fullAccess: geminiTurbo && claudeAutoApprove && codexAutoApprove,
      geminiTurbo, claudeAutoApprove, codexAutoApprove, codexReadOnly
    },
    gemini: {
      ...current.gemini,
      model: geminiModel,
      effort: geminiEffort
    },
    claudeCode: {
      model: nativeModel?.value ?? "",
      effort: nativeModel?.efforts.includes(nativeEffort) ? nativeEffort : "",
      readOnly: flag(native?.readOnly, current.claudeCode.readOnly)
    },
    claude: !input.claude ? current.claude : {
      ...current.claude,
      model: claudeModel,
      effort: claudeEffort,
      fallbackModel: option(input.claude?.fallbackModel) || current.claude.fallbackModel,
      defaultModel: `${claudeModel}-${claudeEffort}`,
      heavyModel: `${claudeModel}-high`
    },
    codex: {
      ...current.codex,
      model: codexModel,
      effort: codexEffort
    },
    studioPort: current.studioPort,
    observatoryUrl: typeof input.observatoryUrl === "string" && input.observatoryUrl.trim()
      ? input.observatoryUrl.trim()
      : current.observatoryUrl
  };

  // The external dispatch/resume shim reads the legacy Codex settings.
  if (next.roles.executor.cliId === "codex") {
    next.codex.model = next.roles.executor.model || next.codex.model;
    next.codex.effort = next.roles.executor.effort || next.codex.effort;
  }
  writeJson(configPath(home, "config.json"), next);
  return next;
}
