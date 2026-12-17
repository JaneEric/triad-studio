import { useCallback, useRef, useState } from "react";
import { systemText, t, type Message } from "../i18n";
import type { CliPreference, CliSnapshot, CliState, CliStatus } from "../types";
import { AgentLogo, Icon } from "../ui";

const labels = {
  ready: "已就绪", needs_login: "需本机登录", timeout: "探测超时", not_installed: "未安装"
} satisfies Record<CliState, Message>;

function isSnapshot(data: CliSnapshot | null): data is CliSnapshot {
  return !!data && typeof data.onboardingCompleted === "boolean" && Array.isArray(data.clis) &&
    data.clis.length > 0 && data.clis.every(cli => cli && typeof cli.id === "string" &&
      typeof cli.name === "string" && typeof cli.linked === "boolean" && Object.hasOwn(labels, cli.state));
}

// Both dialogs share one request at a time and the latest confirmed preferences.
export function useCliLinks() {
  const [data, setData] = useState<CliSnapshot | null>(null);
  const [error, setError] = useState<Message | null>(null);
  const [busy, setBusy] = useState("");
  const pending = useRef(false);

  const request = useCallback(async (action: string, patch?: CliPreference) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError(null);
    try {
      const endpoint = patch ? "/" + encodeURIComponent(action) + "/link" : action === "scan" ? "/scan" : "";
      const response = await fetch("/api/clis" + endpoint, patch ? {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch)
      } : { method: action === "scan" ? "POST" : "GET" });
      if (!response.ok) throw new Error();
      const next = await response.json();
      if (!isSnapshot(next)) throw new Error();
      setData(next);
    } catch {
      setError(patch ? "保存 CLI 设置失败，请检查路径后重试。" : "无法读取本地 CLI，请重新扫描。");
    } finally {
      pending.current = false;
      setBusy("");
    }
  }, []);

  return { data, busy, error, request };
}

export type CliLinks = ReturnType<typeof useCliLinks>;

function shortPath(file: string) {
  return file.replace(/^(?:\/Users\/|\/home\/|[a-z]:[\\/]Users[\\/])[^\\/]+/i, "~");
}

function CliRow({ cli, links }: { cli: CliStatus; links: CliLinks }) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string>();
  const [copied, setCopied] = useState<boolean>();
  const { id, linked, state, version, customPath, manualReady } = cli;
  const name = id === "codebuddy" ? "WorkBuddy" : cli.name;
  const file = cli.path || customPath;
  const login = cli.loginCommand ?? cli.loginHint;
  const value = draft ?? customPath ?? "";
  const busy = !!links.busy;
  const update = (patch: CliPreference) => links.request(id, patch);

  async function copy() {
    try {
      await navigator.clipboard.writeText(login);
      setCopied(true);
    } catch { setCopied(false); }
  }

  return <li className="sp-cli-row" data-cli-id={id} data-state={state} aria-busy={links.busy === id}>
    <div className="sp-cli-main">
      <button type="button" className="sp-cli-summary" onClick={() => setExpanded(!expanded)}
        aria-label={t("配置 {name} 的路径", { name })} aria-expanded={expanded}>
        <AgentLogo agent={id} size="md" />
        <span className="sp-cli-info">
          <span className="sp-cli-name">{name}</span>
          {(version || file) && <span className="sp-cli-meta" title={file}>
            {version && <span>{version}</span>}{file && <span className="sp-cli-file"><bdi dir="ltr">{shortPath(file)}</bdi></span>}
          </span>}
        </span>
        <Icon name="chevronDown" size="sm" />
      </button>
      <span className="sp-cli-state">
        {state !== "not_installed" && <Icon name={state === "ready" ? "check" : state === "timeout" ? "clock" : "lock"} size="sm" />}
        {t(labels[state])}
      </span>
      {(linked || state !== "not_installed") ?
        <button type="button" className={linked ? "sp-btn-ghost" : "sp-btn-ink"} disabled={busy}
          aria-pressed={linked} onClick={() => void update({ linked: !linked })}>
          {linked ? t("取消 Link") : "Link"}
        </button> :
        <button type="button" className="sp-btn-ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t("配置路径")}
        </button>}
    </div>
    {state === "needs_login" && <div className="sp-cli-help">
      <code>{systemText(cli.loginHint)}</code>
      <button type="button" className="sp-mini-action" onClick={() => void copy()}>
        <Icon name={copied ? "check" : "copy"} size="sm" />{copied ? t("已复制") : t("复制登录命令")}
      </button>
      {copied === false && <span role="alert">{t("复制失败，请选择文本手动复制")}</span>}
    </div>}
    {(state === "timeout" || (manualReady && cli.path)) && <div className="sp-cli-help">
      <span>{manualReady ? t("已手动确认登录") : t("如果已在终端登录，可手动确认。")}</span>
      <button type="button" className="sp-mini-action" disabled={busy} onClick={() => void update({ manualReady: !manualReady })}>
        {manualReady ? t("恢复自动探测") : t("标记为已登录")}
      </button>
    </div>}
    {expanded && <form className="sp-cli-path" onSubmit={event => {
      event.preventDefault();
      if (!busy && value.trim() !== (customPath ?? "")) void update({ customPath: value.trim() });
    }}>
      <label>
        <span>{t("自定义路径")}</span>
        <input className="s-input" spellCheck={false} value={value} disabled={busy}
          placeholder={cli.path ?? t("可执行文件的完整路径")} onChange={event => setDraft(event.target.value)} />
      </label>
      <button type="submit" className="sp-btn-ghost" disabled={busy || value.trim() === (customPath ?? "")}>{t("保存路径")}</button>
      <p>{state === "not_installed" && <>{systemText(cli.installHint)} · </>}{t("留空并保存可恢复自动查找。")}</p>
    </form>}
  </li>;
}

export function CliLinkList({ links }: { links: CliLinks }) {
  const { data, busy, error, request } = links;
  const clis = data?.clis ?? [];
  const installed = clis.filter(cli => cli.linked || cli.state !== "not_installed")
    .sort((a, b) => Number(b.linked) - Number(a.linked) || Number(b.state === "ready") - Number(a.state === "ready"));
  const missing = clis.filter(cli => !cli.linked && cli.state === "not_installed");
  const row = (cli: CliStatus) => <CliRow key={cli.id} cli={cli} links={links} />;
  const scanning = busy === "load" || busy === "scan";

  return <section className="sp-cli-list" aria-label={t("本地 CLI")}>
    <div className="sp-cli-tools">
      <span role="status">{data && t("已 Link {n} / {total}", { n: clis.filter(cli => cli.linked).length, total: clis.length })}</span>
      <button type="button" className={scanning ? "sp-mini-action is-busy" : "sp-mini-action"}
        disabled={!!busy} onClick={() => void request("scan")}>
        <Icon name="refresh" size="sm" />{scanning ? t("正在扫描…") : t("重新扫描")}
      </button>
    </div>
    {error && <p role="alert">{t(error)}</p>}
    {!!installed.length && <ul>{installed.map(row)}</ul>}
    {!!missing.length && <details open className="sp-cli-missing">
      <summary>{t("未安装")} · {missing.length}</summary>
      <ul>{missing.map(row)}</ul>
    </details>}
  </section>;
}
