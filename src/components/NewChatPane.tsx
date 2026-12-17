import type { ComposerModelContext } from "./ComposerModelPicker";
import { useRef, useState } from "react";
import { t, systemText } from "../i18n";
import type { AttachmentRef, LedgerEntry, TurnOverride } from "../types";
import { Icon, LoadingLabel } from "../ui";
import { MultimodalComposer } from "./MultimodalComposer";

const scenes = [
  ["terminal", "代码开发与排障", "请帮我复现并定位这个问题，给出最小修复方案和回归测试步骤。现象是"],
  ["file", "论文与数据分析", "请梳理研究问题、数据来源和分析方法，区分证据与推测，并指出局限。研究主题是"],
  ["image", "自媒体素材与脚本", "请根据素材写一份短视频脚本，按镜头列出画面、旁白和时长。目标受众是"],
  ["grid", "UI 界面与方案评审", "请从用户流程、视觉层级和可访问性评审界面，按影响排序并给出修改建议。核心场景是"]
] as const;

export interface ChatDraft {
  id: string;
  cwd: string;
  manual: boolean;
  created?: LedgerEntry;
}

interface Props {
  modelContext: ComposerModelContext;
  draft: ChatDraft;
  onUpdate: (patch: Partial<Omit<ChatDraft, "id">>) => void;
  onCancel: () => void;
  onRefresh: () => void;
}

export function NewChatPane({ modelContext, draft, onUpdate, onCancel, onRefresh }: Props) {
  const pane = useRef<HTMLElement>(null);
  const { cwd, manual } = draft;
  const [name, setName] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const locked = choosing || sending;

  function fillScene(text: string) {
    const input = pane.current?.querySelector("textarea");
    if (!input || input.disabled || input.readOnly) return;
    const replace = !input.value.trim() || scenes.some(([, , key]) => t(key) === input.value);
    // Use the composer's own input handler without resetting attachments or model overrides.
    input.setRangeText(replace ? text : "\n" + text, replace ? 0 : input.value.length, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }

  function switchMode(usePath: boolean) {
    onUpdate({ manual: usePath });
    setError("");
  }

  async function chooseFolder() {
    setChoosing(true);
    setError("");
    try {
      const response = await fetch("/api/projects/choose", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error();
      if (result.cwd) onUpdate({ cwd: result.cwd, manual: true });
    } catch {
      onUpdate({ manual: true });
      setError(t("无法打开文件夹选择器"));
    } finally { setChoosing(false); }
  }

  async function send(message: string, attachments: AttachmentRef[], override?: TurnOverride) {
    if (locked || inFlight.current) return false;
    if (manual && !cwd.trim()) {
      setError(t("请填写完整的文件夹路径"));
      return false;
    }
    setSending(true);
    setError("");
    inFlight.current = true;
    try {
      const response = await fetch("/api/intervene", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newChat: true, override, respondAsync: true, taskType: "event", taskId: draft.id, target: "gemini",
          cwd: manual ? cwd.trim() : "", projectName: manual ? "" : name.trim(),
          text: message || t("已附带 {n} 个附件", { n: attachments.length }), attachments
        })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(systemText(result.error || "") || t("发送消息失败"));
      if (result.entry?.id === draft.id) onUpdate({ created: result.entry });
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("发送消息失败"));
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
      onRefresh();
    }
  }

  return <section className="sp-right-pane sp-new-chat" aria-label={t("新对话")} ref={pane}>
    <div className="sp-new-content">
      <div className="sp-new-heading">
        <h1>{t("新对话")}</h1>
        <button type="button" className="sp-mini-action" disabled={locked} onClick={onCancel}>
          <Icon name="arrowLeft" size="sm" />{t("取消")}
        </button>
      </div>
      <MultimodalComposer modelContext={modelContext} autoFocus pane={pane} busy={sending} disabled={choosing} canStop={false}
        stopping={false} onStop={() => {}} onSend={send} />
      <div className="sp-directory">
        <label className="sp-directory-field">
          <Icon name="folder" />
          {manual ? <input key="path" type="text" aria-label={t("项目目录")} disabled={locked}
            autoFocus={!cwd} value={cwd} spellCheck={false} placeholder="~/Documents/…"
            onChange={e => { onUpdate({ cwd: e.target.value }); setError(""); }} />
          : <input key="name" type="text" aria-label={t("项目名称（选填）")} disabled={locked}
            value={name} maxLength={48} placeholder={t("项目名称（选填）")}
            onChange={e => { setName(e.target.value); setError(""); }} />}
        </label>
        <button type="button" className="sp-mini-action" disabled={locked} onClick={() => switchMode(!manual)}>
          {manual ? t("自动新建") : t("输入路径")}
        </button>
        <button type="button" className="sp-btn-ghost" disabled={locked} onClick={chooseFolder}>
          {choosing ? <LoadingLabel>{t("选择文件夹")}</LoadingLabel> : t("选择文件夹")}
        </button>
      </div>
      <div className="sp-directory-hint" aria-live="polite">
        {error ? <span className="sp-inline-error" role="alert">{error}</span>
          : sending ? <LoadingLabel>{t("正在创建对话")}</LoadingLabel>
          : manual ? cwd.trim() : <>{t("发送后在「文稿」中创建")} · ~/Documents/Triad Studio/{name.trim()}</>}
      </div>
      <div className="sp-scenes">
        {scenes.map(([icon, label, prompt]) => <button type="button" key={icon} disabled={locked}
          onClick={() => fillScene(t(prompt))}>
          <Icon name={icon} /><span>{t(label)}</span><Icon name="arrowRight" size="sm" />
        </button>)}
      </div>
      <p className="sp-local-note"><Icon name="lock" size="sm" />{t("本机 127.0.0.1 运行 · 复用本地 CLI 登录状态 · 模型请求由 CLI 发送")}</p>
    </div>
  </section>;
}
