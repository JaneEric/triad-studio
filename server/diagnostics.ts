import { readFileSync } from "node:fs";
import os from "node:os";
import { CLI_REGISTRY } from "./adapters/registry.js";
import type { CliStatus, Diagnostics, LedgerEntry, RoleBindings, RoleSlot } from "./types.js";

// Never forward a probe's first line: it may contain a path, login or warning.
function version(value: unknown) {
  return typeof value === "string" ? value.match(/(?:^|\s)v?(\d{1,5}\.\d{1,5}(?:\.\d{1,7})?)(?=$|[\s+-])/i)?.[1] ?? null : null;
}

function role(slot: RoleSlot) {
  const cliId = CLI_REGISTRY.find(cli => cli.id === slot.cliId)?.id ?? "unknown";
  // Custom model identifiers are free text. Only emit recognized model families
  // and public variant names, even for identifiers which look like valid slugs.
  const model = slot.model;
  const standard = /^(?:gpt-\d(?:\.\d)?(?:-(?:astra|sol|mini|nano|pro|codex|max)){0,2}|o[134](?:-mini)?|claude-(?:opus|sonnet|haiku)(?:-\d){0,2}|gemini-\d(?:\.\d)?-(?:neon|carbon|hydrogen|pro|flash))$/;
  return { cliId, model: !model ? "default" : typeof model === "string" && standard.test(model) ? model : "custom" };
}

// Cache only the references needed to look up a structured failure on demand.
// The ledger is already ordered newest first. Never include IDs in the report.
export function recentErrors(ledger: LedgerEntry[]) {
  return ledger.filter(entry => !entry.simulated && (entry.status === "failed" || entry.status === "blocked"))
    .slice(0, 10).map(({ id, kind, status }) => ({ id, kind, status }));
}

const errorCodes = new Set(["AUTH_REQUIRED", "TIMEOUT", "CANCELLED", "NOT_INSTALLED", "SPAWN_ERROR",
  "EXIT_ERROR", "CLI_UNLINKED", "READ_ONLY", "EXECUTION_ERROR", "INTERRUPTED", "QUOTA_EXHAUSTED"]);

export function buildDiagnostics(clis: CliStatus[], roles: RoleBindings, errors: ReturnType<typeof recentErrors>,
  lookupError?: (id: string) => string | undefined): Diagnostics {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return {
    os: { platform: os.platform(), major: Number.parseInt(os.release(), 10) },
    nodeVersion: version(process.versions.node),
    studioVersion: version(pkg.version),
    clis: CLI_REGISTRY.map(({ id }) => {
      const cli = clis.find(item => item.id === id);
      const state = cli?.state;
      return { id, state: state === "ready" || state === "needs_login" || state === "timeout" ? state : "not_installed",
        version: version(cli?.version) };
    }),
    roles: { coordinator: role(roles.coordinator), reviewer: role(roles.reviewer), executor: role(roles.executor) },
    errors: errors.slice(0, 10).map(({ id, kind, status }) => {
      const code = kind === "chat" ? lookupError?.(id) : undefined;
      return {
        type: kind === "chat" || kind === "consult" ? kind : "task",
        code: code && errorCodes.has(code) ? code : status === "blocked" ? "BLOCKED" : "FAILED"
      };
    })
  };
}
