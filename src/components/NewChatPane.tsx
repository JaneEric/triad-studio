import { useRef, useState } from "react";
import { t, systemText } from "../i18n";
import type { AttachmentRef, LedgerEntry } from "../types";
import { Icon, LoadingLabel } from "../ui";
import { MultimodalComposer } from "./MultimodalComposer";

export interface ChatDraft {
  id: string;
  cwd: string;
  manual: boolean;
  created?: LedgerEntry;
}

interface Props {
  draft: ChatDraft;
  onUpdate: (patch: Partial<ChatDraft>) => void;
  onCancel: () => void;
  onRefresh: () => void;
}

export function NewChatPane({ draft, onUpdate, onCancel, onRefresh }: Props) {
  const pane = useRef<HTMLElement>(null);
  const { cwd, manual } = draft;
  const [name, setName] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const locked = choosing || sending;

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

  async function send(message: string, attachments: AttachmentRef[]) {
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
          newChat: true, respondAsync: true, taskType: "event", taskId: draft.id, target: "gemini",
          cwd: manual ? cwd.trim() : "", projectName: manual ? "" : name.trim(),
          text: message || t("已附带 {n} 个附件", { n: attachments.length }), attachments
        })
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(systemText(result.error || "") || t("发送消息失败"));
      if (result.entry?.id === draft.id) onUpdate({ created: result.entry });
      // Stay locked until App mounts the existing conversation, even with
      // an older server that supplies the entry only in a subsequent snapshot.
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("发送消息失败"));
      inFlight.current = false;
      setSending(false);
      return false;
    } finally {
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
      <MultimodalComposer autoFocus pane={pane} busy={sending} disabled={choosing} canStop={false}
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
    </div>
  </section>;
}
