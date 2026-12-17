import { cliLogo, cliNames } from "../../../server/routing";
import type { GuardAction, StreamBlock } from "../../../server/types";
export type { GuardAction, InterventionRecord, StreamBlock } from "../../../server/types";
import { Attachment } from "./Attachment";
import { t, systemText, locale } from "../../i18n";
import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { AGENT_BRAND, AgentLogo } from "../brand/AgentLogo";
import type { Agent } from "./AgentGlyph";
import { LoadingLabel } from "../primitives/Feedback";
import { Icon } from "../primitives/Icons";
import { AppendedText } from "./AppendedText";
import { RichMarkdown } from "./RichMarkdown";
import { activitySummary, failedCommand, groupStreamBlocks, toolCall, type Activity, type ActivityGroup } from "./streamActivity";
import "./conversation.css";

export { groupStreamBlocks } from "./streamActivity";

// Abbreviate home paths in displayed output. Keep source data and user messages intact.
const displayLog = (value: string) => value
  .replace(/\/Users\/[\w.-]+(?=\/)/g, "~")
  .replace(/^([bcdlps-][rwxstST-]{9}[@+]?\s+\d+\s+)\S+(?=\s+\S+\s+\d)/gm, "$1~");

type Command = Extract<StreamBlock, { type: "command" }>;

const powershell = /^(?:(['"]?)(?:C:\\WINDOWS\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe|powershell)\1[ \t]+-Command|pwsh[ \t]+-c)\s+/i;
const unixShell = /^\/bin\/(?:zsh|bash)[ \t]+-lc\s+/;

export function formatCommandHeadline(rawCommand: string): string {
  const raw = rawCommand.trim();
  const wrapper = raw.match(powershell) ?? raw.match(unixShell);
  let core = raw;
  if (wrapper) {
    const payload = raw.slice(wrapper[0].length).trim();
    const quoted = payload.match(/^(['"])([\s\S]*)\1(?:[ \t]+in[ \t]+.+)?$/);
    core = quoted ? quoted[2].trim() : payload;
  }
  return (core || raw).split(/\r?\n|\r/, 1)[0].trim();
}

// Keep departing content only for the duration of its CSS transition.
function Fold({ show, children, id }: { show: boolean; children: React.ReactNode; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(show);
  useLayoutEffect(() => {
    if (show) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const animations = ref.current?.getAnimations() ?? [];
    if (!animations.length) { setMounted(false); return; }
    let cancelled = false;
    void Promise.allSettled(animations.map(a => a.finished)).then(() => {
      if (!cancelled) setMounted(false);
    });
    return () => { cancelled = true; };
  }, [mounted, show]);
  if (!show && !mounted) return id ? <div id={id} hidden /> : null;
  return <div ref={ref} id={id} className="cs-fold" data-open={show} inert={!show} aria-hidden={!show}>
    <div>{children}</div>
  </div>;
}

type Toggle = { open: boolean; onToggle: () => void };

function DisclosureButton({ label, open, onToggle, controls }: Toggle & { label: string; controls: string }) {
  return <button type="button" className="cs-disclosure-row" aria-expanded={open} aria-controls={controls}
    onClick={e => { e.currentTarget.focus({ preventScroll: true }); onToggle(); }} data-tip={label}>
    <Icon name="chevronDown" size="sm" /><span className="cs-disclosure-label" key={label}>{label}</span>
  </button>;
}

function Disclosure({ label, children, failed = false, ...toggle }: Toggle & {
  label: string; children: React.ReactNode; failed?: boolean;
}) {
  const id = useId();
  return <div className={failed ? "cs-disclosure is-failed" : "cs-disclosure"}>
    <DisclosureButton label={label} controls={id} {...toggle} />
    <Fold id={id} show={toggle.open}><div className="cs-disclosure-content">{children}</div></Fold>
  </div>;
}

function CommandRow({ block, ...toggle }: { block: Command } & Toggle) {
  const [raw, setRaw] = useState(false);
  const id = useId();
  const label = [
    t("已运行") + " " + displayLog(formatCommandHeadline(block.command)),
    block.durationText, block.exitCode !== 0 && t("退出") + " " + block.exitCode
  ].filter(Boolean).join(" · ");
  return <Disclosure {...toggle} failed={block.exitCode !== 0} label={label}>
    <button type="button" className="cs-text-button" aria-expanded={raw} aria-controls={id} onClick={() => setRaw(!raw)}>
      {t(raw ? "收起原始命令" : "查看原始命令")}
    </button>
    <pre id={id} hidden={!raw} className="cs-output cs-raw-command">{raw && block.command}</pre>
    <pre className="cs-output">{displayLog(block.output) || t("无终端输出")}</pre>
  </Disclosure>;
}

function Brief({ block }: { block: Extract<StreamBlock, { type: "brief" }> }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  if (block.body.length <= 600) return <RichMarkdown markdown={block.body} />;
  return <div className="cs-brief">
    <div className="sp-collapse" data-open={!expanded} inert={expanded}><div>
      <p className="cs-brief-preview">{block.body.split("\n").find(line => line.trim())}</p>
    </div></div>
    <button type="button" className="cs-text-button" aria-expanded={expanded} aria-controls={id} onClick={e => { e.currentTarget.focus({ preventScroll: true }); setExpanded(!expanded); }}>
      {expanded ? t("收起简报") : t("展开简报")}
    </button>
    <div id={id} className="sp-collapse" data-open={expanded} inert={!expanded}><div><RichMarkdown markdown={block.body} /></div></div>
  </div>;
}

type GuardProps = {
  onGuardAction?: (interventionId: string, action: GuardAction) => void;
  busy?: boolean;
};

function ActivityRow({ block, ...toggle }: { block: Activity } & Toggle) {
  if (block.type === "command") return <CommandRow block={block} {...toggle} />;
  if (block.type === "commentary") {
    const label = toolCall(block)
      ? [t("工具调用"), displayLog(block.text.split("\n", 1)[0])].filter(Boolean).join(" · ")
      : t("思考") + " · " + systemText(displayLog(block.title).replace(/^思考\s*·\s*/, ""));
    return <Disclosure {...toggle} label={label}><pre className="cs-output">
      {block.text ? <AppendedText text={displayLog(block.text)} /> : t("等待输出")}
    </pre></Disclosure>;
  }
  const added = block.files.reduce((n, f) => n + f.added, 0);
  const removed = block.files.reduce((n, f) => n + f.removed, 0);
  return <Disclosure {...toggle} label={t("修改 {n} 个文件", { n: block.files.length }) + " +" + added + " −" + removed}>
    {block.files.map((file, index) => <div className="cs-diff-file" key={index}>
      <div className="cs-diff-file-name">{displayLog(file.path)} <span>+{file.added} −{file.removed}</span></div>
      <pre className="cs-output cs-diff-output">{displayLog(file.hunks).split("\n").map((line, i) => <span key={i} className={line.startsWith("+") ? "cs-diff-line is-added" : line.startsWith("-") ? "cs-diff-line is-removed" : "cs-diff-line"}>{line}{"\n"}</span>)}</pre>
    </div>)}
  </Disclosure>;
}

function ActivityFeed({ group }: { group: ActivityGroup }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState<Set<string>>(() => new Set());
  const { items, live } = group;
  const normal = items.filter(item => !failedCommand(item));
  const recent = live ? normal.slice(-2) : [];
  const showSummary = items.length > 1 && normal.length > recent.length;
  const toggleItem = (key: string) => setDetails(previous => {
    const next = new Set(previous);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  return <div className="cs-activity" data-live={live} data-expanded={expanded}>
    <Fold show={showSummary}>
      <div className="cs-activity-summary">
        <DisclosureButton controls={id} label={activitySummary(group)} open={expanded} onToggle={() => {
          if (expanded) setDetails(new Set());
          setExpanded(!expanded);
        }} />
      </div>
    </Fold>
    <div id={id} className="cs-activity-list">
      {items.map(item => {
        // Never pull a failure or a detail being read out from under the user.
        const open = details.has(item.id);
        const show = !showSummary || expanded || failedCommand(item) || open || recent.includes(item);
        return <Fold key={item.id} show={show}>
          <ActivityRow block={item} open={open} onToggle={() => toggleItem(item.id)} />
        </Fold>;
      })}
    </div>
  </div>;
}

function BlockContent({ block, fresh, onGuardAction, busy }: GuardProps & {
  block: StreamBlock | ActivityGroup;
  fresh: boolean;
}) {
  switch (block.type) {
    case "brief": return <Brief block={block} />;
    case "activity_group": return <ActivityFeed group={block} />;
    case "commentary": return <LoadingLabel>{systemText(block.title)}</LoadingLabel>;
    case "guard_notice": return <div className="cs-guard" data-info={block.code === 0 || undefined} role="status">
      <strong>{systemText(block.title)}</strong><p>{systemText(displayLog(block.message))}</p>
      {block.actions && block.interventionId && onGuardAction && <div className="cs-guard-actions">
        {block.actions.skipReviewer && <button type="button" className="sp-btn-ghost" disabled={busy}
          onClick={() => onGuardAction(block.interventionId!, { skipReviewer: true })}>
          {t(block.reviewFirst ? "跳过顾问直接执行" : "跳过顾问继续")}
        </button>}
        {block.actions.downgradeReviewer && <button type="button" className="sp-btn-ink" disabled={busy}
          onClick={() => onGuardAction(block.interventionId!, { downgradeReviewer: true })}>
          {t("降级重试")}
        </button>}
        {block.actions.handoffCliId && <button type="button" className="sp-btn-ink" disabled={busy}
          onClick={() => onGuardAction(block.interventionId!, { handoffCliId: block.actions?.handoffCliId })}>
          {t("切换备用 CLI 执行")} · {cliNames[block.actions.handoffCliId]}
        </button>}
      </div>}
    </div>;
    case "final_markdown": return <RichMarkdown markdown={displayLog(block.markdown)} live={block.live} fresh={fresh} />;
    case "user_message": return <div className="cs-user-bubble" aria-label={`用户 · ${block.target === "note" ? t("批注") : block.cliId ? cliNames[block.cliId] : AGENT_BRAND[block.target].name}`}>
      {block.attachments?.length ? <div className="sp-sent-files">
        {block.attachments.map(file => <Attachment key={file.id} file={file} />)}
      </div> : null}
      {block.text}
    </div>;
  }
}

export interface ConversationStreamProps extends GuardProps {
  blocks: readonly StreamBlock[];
  agent?: Agent;
  model?: string;
  running?: boolean;
}

export function ConversationStream({ blocks, agent = "codex", model, running, busy, onGuardAction }: ConversationStreamProps) {
  const [initialIds] = useState(() => new Set(blocks.map(block => block.id)));
  const [historyEnd] = useState(() => {
    const last = blocks.at(-1);
    return last?.type === "final_markdown" && !last.live ? last.id : undefined;
  });
  let previous: string | null = null;
  const live = running ?? blocks.some((block) => "live" in block && block.live);
  return <div className="cs-stream">
    {groupStreamBlocks(blocks, live).map((block) => {
      const speaker = block.type === "user_message" ? "user" : block.type === "guard_notice" ? block.agent || (block.code === 42 ? "claude" : agent) : "agent" in block ? block.agent : "codex";
      const author = speaker + "/" + (block.cliId || "") + "/" + (block.worker || "");
      const newTurn = previous !== author;
      previous = author;
      const subtitle = (block.worker && displayLog(block.worker)) || (block.type === "final_markdown" ? block.model : speaker === agent && !block.cliId ? model : undefined);
      return <div key={block.id} data-reveal={block.id === historyEnd || undefined} data-incoming={!initialIds.has(block.id) || undefined} className={`cs-block ${newTurn ? "cs-new-turn" : "cs-continuation"} ${speaker === "user" ? "cs-user-turn" : ""}`}>
        {newTurn && speaker !== "user" && <div className="cs-speaker-row">
          <span className="cs-speaker-mark"><AgentLogo agent={block.cliId ? cliLogo(block.cliId) : speaker} size="lg" /></span>
          <span className="cs-speaker-name">{block.cliId ? cliNames[block.cliId] : AGENT_BRAND[speaker].name}</span>
          {subtitle && <span className="cs-speaker-sub" data-tip={subtitle}>{subtitle}</span>}
          {block.ts && <time className="cs-speaker-sub" dateTime={block.ts}>{new Date(block.ts).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}</time>}
        </div>}
        <div className={speaker === "user" ? "" : "cs-message-body"}><BlockContent busy={busy} onGuardAction={onGuardAction} block={block} fresh={!initialIds.has(block.id)} /></div>
      </div>;
    })}
    {live && !blocks.some(b => b.type === "commentary" && b.live && !b.text) && <div className="cs-live"><LoadingLabel>{t("正在输出")}</LoadingLabel></div>}
  </div>;
}
