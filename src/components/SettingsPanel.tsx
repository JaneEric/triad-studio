import { languages, locale, setLocale, t, type Message } from "../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { CliLinkList, type CliLinks } from "./CliLinkList";
import { CLAUDE_CODE_MODELS } from "../../server/types";
import { DEFAULT_ROLES, resolveRoleBindings } from "../../server/routing";
import { RoleBoard, QuotaPolicy } from "./RoleBoard";
import type { RoleBindings, QuotaSnapshot, ModelOption, ModelsCatalog, StudioConfig } from "../types";
import { AGENT_BRAND, AgentLogo, LoadingLabel, Icon, Select, type Wallpaper, type Agent, type CommandItem } from "../ui";

interface SettingsPanelProps {
  tools: CommandItem[];
  quota?: QuotaSnapshot;
  cliLinks: CliLinks;
  onOpenOnboarding: () => void;
  anchor: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  wallpaper: Wallpaper;
  onWallpaperChange: (value: Wallpaper) => void;
  config?: StudioConfig;
  onConfigSaved: (next: StudioConfig) => void;
  onNotify: (message: string) => void;
}

const FALLBACK_CATALOG: Record<Agent, ModelOption[]> = {
  gemini: [
    { value: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { value: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] },
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", efforts: ["low", "medium", "high", "xhigh", "max"] }
  ],
  claude: [
    { value: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "medium", "high"] },
    { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: ["low", "medium", "high"] }
  ],
  codex: [
    { value: "gpt-6.3-astra", label: "GPT-6.3 Astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] },
    { value: "gpt-6.2-astra", label: "GPT-6.2 Astra", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] },
    { value: "gpt-6.2-sol", label: "GPT-6.2 Sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] },
    { value: "gpt-6.1-sol", label: "GPT-6.1 Sol", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] }
  ]
};

const effortNames: Record<string, Message> = {
  minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最高", ultra: "超高"
};
const accessChoices = {
  gemini: [
    ["plan", "规划模式", "先生成方案，保留权限确认。"],
    ["auto", "完全访问", "自动执行，无需逐次确认。"]
  ],
  claude: [
    ["ask", "按需确认", "仅提供建议，保留权限确认。"],
    ["auto", "自动批准", "仅提供建议，跳过权限确认。"]
  ],
  codex: [
    ["read", "只读", "可以读取文件，不能修改。"],
    ["project", "项目内读写", "只能在工作区内修改文件。"],
    ["auto", "完全访问", "可修改项目外的文件，无需逐次确认。"]
  ]
} as const;

function accessFrom({ permissions: p }: StudioConfig) {
  return {
    gemini: p.fullAccess || p.geminiTurbo ? "auto" : "plan",
    claude: (p.claudeAutoApprove ?? p.fullAccess) ? "auto" : "ask",
    codex: p.codexReadOnly ? "read" : p.fullAccess || p.codexAutoApprove ? "auto" : "project"
  };
}

const categories = [
  ["general", "通用", "sliders"], ["roles", "角色分工", "layers"], ["quota", "额度与备用", "refresh"],
  ["models", "模型与权限", "lock"], ["clis", "本地 CLI", "terminal"]
] as const;
type Category = typeof categories[number][0];

function ConfigForm({ config, cliLinks, onConfigSaved, onNotify, close, appearance, onOpenOnboarding, quota }:
    Pick<SettingsPanelProps, "onConfigSaved" | "onNotify" | "cliLinks" | "onOpenOnboarding" | "quota"> &
    { config: StudioConfig; close: () => void; appearance: React.ReactNode }) {
  const [tab, setTab] = useState<Category>("roles");
  const [focusCli, setFocusCli] = useState<string>();
  const [draft, setDraft] = useState(config);
  const roles = draft.roles ?? DEFAULT_ROLES;
  const active = resolveRoleBindings(draft, cliLinks.data?.clis);
  const native = draft.claudeCode ?? { model: "", effort: "", readOnly: false };
  const nativeEfforts = CLAUDE_CODE_MODELS.find(m => m.value === native.model)?.efforts ?? [];
  const reviewer = roles.reviewer;
  const fallbackModel = reviewer.fallbackModel ?? (reviewer.cliId === "agy-claude" ? draft.claude.fallbackModel : "");
  const update = (change: Partial<RoleBindings>) => {
    setDraft({ ...draft, roles: { ...roles, ...change } });
    setError("");
  };
  const board = { config: draft, links: cliLinks, update, quota,
    manage: (id?:string) => { setFocusCli(id); setTab("clis"); }, showPolicy: () => setTab("quota") };
  useLayoutEffect(() => {
    if (tab !== "clis" || !focusCli) return;
    const row = document.querySelector<HTMLElement>('#studio-settings [data-cli-id="' + CSS.escape(focusCli) + '"]');
    row?.scrollIntoView({ block: "center" });
    row?.querySelector("button")?.focus({ preventScroll: true });
  }, [tab, focusCli]);
  const { request } = cliLinks;
  useEffect(() => { void request("load"); }, [request]);

  const [catalog, setCatalog] = useState<ModelsCatalog | null>(null);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [access, setAccess] = useState(() => accessFrom(config));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Message | "">("");

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/models", { signal: controller.signal });
        if (!res.ok) return;
        const data = (await res.json()) as ModelsCatalog;
        if (!controller.signal.aborted) setCatalog(data);
      } catch { /* fall back to defaults */ }
    })();
    return () => controller.abort();
  }, []);

  async function refreshModels() {
    if (refreshingModels) return;
    setError("");
    setRefreshingModels(true);
    try {
      const res = await fetch("/api/models/refresh", { method: "POST" });
      if (!res.ok) throw new Error("刷新模型列表失败");
      const data = (await res.json()) as ModelsCatalog;
      setCatalog(data);
      onNotify(t("模型列表已更新"));
    } catch {
      setError("刷新模型列表失败");
    } finally {
      setRefreshingModels(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (active.reviewer.enabled && reviewer.onExhausted === "downgrade" &&
        (!fallbackModel?.trim() || fallbackModel.trim() === active.reviewer.model ||
          !/^[A-Za-z0-9][A-Za-z0-9_./:@+-]{0,159}$/.test(fallbackModel.trim()))) {
      setTab("quota");
      setError("请填写不同于当前模型的备用模型名");
      return;
    }
    const permissions = {
      fullAccess: Object.values(access).every(mode => mode === "auto"),
      geminiTurbo: access.gemini === "auto",
      claudeAutoApprove: access.claude === "auto",
      codexAutoApprove: access.codex === "auto",
      codexReadOnly: access.codex === "read"
    };
    setError("");
    setSaving(true);
    try {
      const response = await fetch("/api/config", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ permissions, roles, claudeCode: native, gemini: draft.gemini, codex: draft.codex,
            claude: { model: draft.claude.model, effort: draft.claude.effort } })
      });
      if (!response.ok) throw new Error("保存配置失败，请重试");
      const next: StudioConfig = await response.json();
      onConfigSaved(next);
      onNotify(t("设置已保存"));
      close();
    } catch {
      setError("保存配置失败，请重试");
    } finally { setSaving(false); }
  }

  return <div className="sp-preferences">
    <nav role="tablist" aria-label={t("设置")} className="sp-category-nav">
      {categories.map(([key, label, icon],index) =>
        <button type="button" role="tab" key={key} aria-selected={key === tab} id={"pref-" + key}
          aria-controls="sp-pref-page" tabIndex={key === tab ? 0 : -1}
          onClick={() => { setFocusCli(undefined); setTab(key); }}
          onKeyDown={e => {
            const d = ["ArrowDown","ArrowRight"].includes(e.key) ? 1 : ["ArrowUp","ArrowLeft"].includes(e.key) ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const to = categories[(index+d+categories.length)%categories.length][0];
            setTab(to);
            document.getElementById("pref-"+to)?.focus();
          }}><Icon name={icon} />{t(label)}</button>)}
    </nav>
    <div className="sp-pref-main" role="tabpanel" id="sp-pref-page" aria-labelledby={"pref-"+tab}>
      <div key={tab} className="sp-settings-scroll">
        <div className="sp-category-heading">
          {t(categories.find(([key]) => tab === key)![1])}
          {tab === "roles" && <button type="button" className="sp-mini-action" onClick={() => update(structuredClone(DEFAULT_ROLES))}>
            <Icon name="refresh" size="sm" />{t("重置为默认")}
          </button>}
        </div>
        {tab === "general" && appearance}
        {tab === "roles" && <RoleBoard {...board} />}
        {tab === "quota" && <QuotaPolicy {...board} />}
        {tab === "clis" && <>
          <CliLinkList links={cliLinks}/>
          <button type="button" className="sp-mini-action" onClick={onOpenOnboarding}><Icon name="terminal"/>{t("本地 CLI 引导")}</button>
        </>}
        {tab === "models" && <fieldset disabled={saving} className="sp-model-section">
        <legend className="s-sr-only">{t("模型与权限")}</legend>
        <div className="sp-legend-row">
          <span aria-hidden="true" />
          <button type="button" className={refreshingModels ? "sp-mini-action is-busy" : "sp-mini-action"}
            onClick={() => void refreshModels()} disabled={refreshingModels}>
            <Icon name="refresh" size="sm" />{refreshingModels ? t("刷新中…") : t("刷新模型")}
          </button>
        </div>
        <div className="sp-model-config">
          <div className="sp-model-head" aria-hidden="true">
            <span>{t("模型")}</span><span>{t("思考程度")}</span><span>{t("访问权限")}</span>
          </div>
          {(["gemini", "claude", "codex"] as const).map(agent => {
            const models = catalog?.[agent]?.length ? catalog[agent] : FALLBACK_CATALOG[agent];
            const { model, effort } = draft[agent];
            const efforts = models.find(item => item.value === model)?.efforts ?? FALLBACK_CATALOG[agent][0].efforts;
            const name = agent === "claude" ? "Claude AGY" : AGENT_BRAND[agent].name;
            const choices = accessChoices[agent];
            const selected = choices.find(([mode]) => mode === access[agent])!;
            const label = (key: Message) => name + " " + t(key);
            return <div className="sp-model-card-row" key={agent} role="group" aria-label={name}>
              <div className="sp-model-name"><AgentLogo agent={agent} size="sm" />{name}</div>
              <div className="sp-model-controls">
                <Select label={label("模型")} value={model} options={models} onChange={nextModel => {
                  const levels = models.find(item => item.value === nextModel)?.efforts;
                  const nextEffort = levels?.length && !levels.includes(effort) ? levels.at(-1)! : effort;
                  setDraft({ ...draft, [agent]: { ...draft[agent], model: nextModel, effort: nextEffort } });
                }} />
                <Select label={label("思考程度")} value={effort}
                  options={efforts.map(level => ({ label: effortNames[level] ? t(effortNames[level]) : level, value: level }))}
                  onChange={next => setDraft({ ...draft, [agent]: { ...draft[agent], effort: next } })} />
                <Select label={label("访问权限")} value={access[agent]}
                  options={choices.map(([value, key]) => ({ value, label: t(key) }))}
                  onChange={next => setAccess({ ...access, [agent]: next })} />
              </div>
              <p key={selected[0]} className="sp-access-hint" aria-live="polite">{t(selected[2])}</p>
            </div>;
          })}
          <div className="sp-model-card-row" role="group" aria-label="Claude Code">
            <div className="sp-model-name"><AgentLogo agent="claude-code" size="sm"/>Claude Code · Anthropic</div>
            <div className="sp-model-controls">
              <Select label={"Claude Code " + t("模型")} value={native.model}
                options={[{ value: "", label: t("CLI 默认") }, ...CLAUDE_CODE_MODELS]}
                onChange={model => setDraft({...draft, claudeCode:{...native, model, effort:""}})}/>
              <Select label={"Claude Code " + t("思考程度")} value={native.effort} disabled={!nativeEfforts.length}
                options={[{value:"",label:t("CLI 默认")}, ...nativeEfforts.map(value => ({value,label:t(effortNames[value])}))]}
                onChange={effort => setDraft({...draft, claudeCode:{...native, effort}})}/>
              <Select label={"Claude Code " + t("访问权限")} value={native.readOnly ? "plan" : "acceptEdits"}
                options={[{value:"plan",label:t("只读")},{value:"acceptEdits",label:t("允许编辑")}]}
                onChange={mode => setDraft({...draft, claudeCode:{...native, readOnly:mode === "plan"}})}/>
            </div>
            <p className="sp-access-hint">{t("使用独立的 Claude Code 登录和额度。统筹与顾问始终只读。")}</p>
          </div>
        </div>
        </fieldset>}
      </div>
    <form className="sp-settings-footer" onSubmit={save}>
      {error ? <span role="alert" className="sp-inline-error">{t(error)}</span> : <span />}
      <button type="button" className="sp-btn-ghost" onClick={close} disabled={saving}>{t("取消")}</button>
      <button type="submit" className="sp-btn-ink" disabled={saving}>{saving ? <LoadingLabel>{t("保存中")}</LoadingLabel> : t("保存设置")}</button>
    </form>
    </div>
  </div>;
}

export function SettingsPanel({ anchor, onClose: close, config, wallpaper, onWallpaperChange, onConfigSaved, onNotify,
  tools, cliLinks, onOpenOnboarding, quota }: SettingsPanelProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement instanceof HTMLButtonElement ? document.activeElement : anchor.current;
    dialog.showModal();
    return () => { dialog.close(); trigger?.focus({ preventScroll: true }); };
  }, [anchor]);

  const appearance = <>
    <fieldset className="sp-local-settings">
      <div className="sp-setting-row"><span>{t("界面语言")}</span>
        <Select label={t("界面语言")} value={locale()} options={languages} onChange={setLocale} />
      </div>
      <div className="sp-setting-row"><span>{t("背景主题")}</span><div className="sp-theme-options" role="group" aria-label={t("背景主题")}>
        {(["plain", "wave"] as const).map(id => <button type="button" key={id} aria-pressed={wallpaper === id} onClick={() => onWallpaperChange(id)}>
          {id === "plain" ? t("默认") : t("点阵波浪")}
        </button>)}
      </div></div>
    </fieldset>
    <fieldset className="sp-tool-links">
      <legend className="s-sr-only">{t("本地工具")}</legend>
      {tools.map(item => <button type="button" className="sp-btn-ghost" aria-haspopup="dialog"
        key={item.id} onClick={item.onSelect}>{item.icon}{item.label}</button>)}
      <p className="sp-local-note"><Icon name="lock" size="sm" />{t("本机 127.0.0.1 运行 · 复用本地 CLI 登录状态 · 模型请求由 CLI 发送")}</p>
    </fieldset>
  </>;

  return <dialog ref={ref} id="studio-settings" className="s-ui sp-settings-panel" aria-labelledby="studio-settings-title"
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => {
      if (event.target !== event.currentTarget) return;
      const r = event.currentTarget.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close();
    }}>
    <header className="sp-settings-header">
      <h2 id="studio-settings-title">{t("设置")}</h2>
      <button type="button" className="sp-icon-btn" aria-label={t("关闭")} onClick={close}><Icon name="close" /></button>
    </header>
    {config ? <ConfigForm config={config} cliLinks={cliLinks} onConfigSaved={onConfigSaved} onNotify={onNotify}
      close={close} onOpenOnboarding={onOpenOnboarding} appearance={appearance} quota={quota}/>
      : <LoadingLabel>{t("正在读取配置")}</LoadingLabel>}
  </dialog>;
}
