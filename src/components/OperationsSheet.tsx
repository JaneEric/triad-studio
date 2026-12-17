import { resolveRoleBindings, cliNames } from "../../server/routing";
import { t, systemText } from "../i18n";
import React, { useEffect, useState } from "react";
import type { StudioSnapshot } from "../types";
import {
  ConsultComposer,
  Modal,
  Tabs,
  TaskSpecComposer,
  type ConsultSpec,
  type TaskSpec
} from "../ui";

interface OperationsSheetProps {
  open: boolean;
  initialTab: "codex" | "claude";
  defaultCwd?: string;
  snapshot: StudioSnapshot;
  failedRounds: number;
  onClose: () => void;
  onSuccess: (message: string, focusId?: string) => void;
}

const REASON_TO_CLI: Record<string, string> = {
  审美定调: "aesthetic",
  关键架构: "architecture",
  "卡壳·2轮": "stuck",
  用户点名: "explicit"
};

export const OperationsSheet: React.FC<OperationsSheetProps> = ({
  open,
  initialTab,
  defaultCwd,
  snapshot,
  failedRounds,
  onClose,
  onSuccess
}) => {
  const [tab, setTab] = useState<"codex" | "claude">(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, open]);

  const roles = snapshot.config.resolvedRoles ?? resolveRoleBindings(snapshot.config);
  const codex = roles.executor.cliId === "codex";
  const execution = t("执行") + " · " + cliNames[roles.executor.cliId];
  const review = t("顾问") + " · " + (roles.reviewer.enabled ? cliNames[roles.reviewer.cliId] : t("已关闭"));

  const handleCodexSubmit = async (spec: TaskSpec) => {
    const promptLines = [
      `# ${t("目标")}\n${spec.goal}`,
      `\n# ${t("目标文件")}\n${spec.targetFiles.map((f) => `- ${f}`).join("\n")}`,
      spec.allowed ? `\n# ${t("允许修改范围")}\n${spec.allowed}` : "",
      spec.forbidden ? `\n# ${t("禁止修改范围")}\n${spec.forbidden}` : "",
      spec.constraints ? `\n# ${t("约束条件")}\n${spec.constraints}` : "",
      `\n# ${t("验收命令")}\n${spec.verifyCommand}`
    ]
      .filter(Boolean)
      .join("\n");

    const res = await fetch("/api/dispatch/codex", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        respondAsync: true, cwd: spec.workingDirectory.trim(),
        priority: spec.priority,
        domain: spec.domain || "coding",
        summary: spec.goal,
        prompt: promptLines,
        write: spec.write
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(systemText(data.error || "") || t("派单失败"));
    }
    onSuccess(t("任务单已提交。"), data.taskId ?? data.jobId);
    onClose();
  };

  const handleClaudeSubmit = async (spec: ConsultSpec) => {
    const cliReason = spec.reason ? REASON_TO_CLI[spec.reason] ?? "general" : "general";
    const composed = [
      spec.question,
      spec.context ? `\n## ${t("补充上下文")}\n${spec.context}` : "",
      spec.targetFiles.length ? `\n## ${t("相关文件")}\n${spec.targetFiles.join("\n")}` : ""
    ]
      .filter(Boolean)
      .join("\n");

    const res = await fetch("/api/consult/claude", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        respondAsync: true, cwd: spec.workingDirectory.trim(),
        reason: cliReason,
        summary: `${spec.reason ? t(spec.reason) : "Claude"}：${spec.question.slice(0, 32)}`,
        prompt: composed
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(systemText(data.error || "") || t("请示失败"));
    }
    onSuccess(t("只读请示已提交。"), data.taskId);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tab === "codex" ? execution : review}
      className="sp-sheet-modal"
    >
      <Tabs
        label={t("操作切换")}
        value={tab}
        onChange={setTab}
        items={[
          {
            value: "codex",
            label: execution,
            content: (
              <div style={{ marginTop: 18 }}>
                <TaskSpecComposer
                  key={`codex-${defaultCwd || "default"}`}
                  defaultValue={{
                    workingDirectory: defaultCwd ?? "",
                    domain: "coding",
                    verifyCommand: "npm run typecheck && npm run build"
                  }}
                  className={codex ? "" : "sp-custom-executor"}
                  readOnly={codex ? snapshot.config.permissions.codexReadOnly : roles.executor.cliId === "claude-code" && snapshot.config.claudeCode?.readOnly}
                  quota={codex ? snapshot.quota.codex.remainingPercent : null}
                  onSubmit={handleCodexSubmit}
                />
              </div>
            )
          },
          {
            value: "claude",
            label: review,
            content: (
              <div style={{ marginTop: 18 }}>
                {roles.reviewer.enabled ? <ConsultComposer
                  className={roles.reviewer.cliId === "agy-claude" ? "" : "sp-custom-reviewer"}
                  key={`claude-${defaultCwd || "default"}`}
                  defaultValue={{
                    workingDirectory: defaultCwd ?? ""
                  }}
                  failedRounds={failedRounds}
                  onSubmit={handleClaudeSubmit}
                /> : <p>{t("在设置的「角色分工」中启用顾问后即可咨询。")}</p>}
              </div>
            )
          }
        ]}
      />
    </Modal>
  );
};
