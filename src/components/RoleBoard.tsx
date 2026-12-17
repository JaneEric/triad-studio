import { Fragment, useState } from "react";
import { atQuotaLimit, cliLogo, cliNames, DEFAULT_ROLES, resolveRoleBindings } from "../../server/routing";
import { locale, t } from "../i18n";
import type { CliStatus, QuotaSnapshot, RoleBindings, StudioConfig } from "../types";
import { AgentLogo, Icon, Select } from "../ui";
import { ClaudeQuotaSources } from "./InlineQuotaStrip";
import type { CliLinks } from "./CliLinkList";

const slots = [
  ["reviewer", "顾问", "Reviewer"],
  ["coordinator", "统筹", "Coordinator"],
  ["executor", "执行", "Executor"]
] as const;
type Role = typeof slots[number][0];
type Source = { id: string; from?: Role };
interface Props {
  config: StudioConfig;
  links: CliLinks;
  quota?: QuotaSnapshot;
  update: (change: Partial<RoleBindings>) => void;
  manage: (id?: string) => void;
  showPolicy: () => void;
}

function getBindings(config: StudioConfig, links: CliLinks) {
  const all = links.data?.clis ?? [];
  const ready = all.filter(c => c.linked && c.state === "ready");
  const active = !links.data && config.resolvedRoles ? config.resolvedRoles : resolveRoleBindings(config, all);
  return { all, ready, active, roles: config.roles ?? DEFAULT_ROLES };
}

export function RoleBoard({ config, links, quota, update, manage, showPolicy }: Props) {
  const { all, active, roles } = getBindings(config, links);
  const scanning = !links.data && !links.error;
  // A slow status probe doesn't undo a saved link. Keep this local to the
  // editor so execution and fallback checks still require a ready CLI.
  const assignable = all.filter(c => c.linked && (c.state === "ready" || c.state === "timeout"));
  const [selected, select] = useState<Role>("coordinator");
  const [drag, setDrag] = useState<Source>();
  const [over, setOver] = useState<Role>();
  const [status, setStatus] = useState("");
  const linkedCount = all.filter(c => c.linked).length;
  const muted = (role: Role) => role === "reviewer" && !active.reviewer.enabled;
  const allowed = (id: string, role: Role) => assignable.some(c => c.id === id && c.capabilities.roles.includes(role))
    && (role !== "reviewer" || linkedCount > 1);
  // Use the same eligibility for the handles, previews, drop and swap controls.
  const valid = (src: Source, role: Role) => allowed(src.id, role) &&
    (src.id !== active[role].cliId || muted(role)) &&
    (!src.from || (!muted(src.from) && !muted(role) && src.from !== role && allowed(active[role].cliId, src.from)));
  const canDrag = (src: Source) => slots.some(([role]) => valid(src, role));

  function assign(src: Source, role: Role) {
    if (!valid(src, role)) return;
    const next: RoleBindings = structuredClone(roles);
    const bind = (key: Role, id: string) => {
      if (key === "coordinator") next.coordinator = { cliId: id };
      if (key === "executor") next.executor = { cliId: id, thresholdPercent: roles.executor.thresholdPercent,
        fallbackCliIds: roles.executor.fallbackCliIds.filter(other => other !== id) };
      if (key === "reviewer") next.reviewer = { cliId: id, enabled: true,
        thresholdPercent: roles.reviewer.thresholdPercent, reviewMode: roles.reviewer.reviewMode,
        onExhausted: id === roles.reviewer.cliId ? roles.reviewer.onExhausted : "skip",
        fallbackModel: id === roles.reviewer.cliId ? roles.reviewer.fallbackModel : undefined };
    };
    if (src.from) bind(src.from, active[role].cliId);
    bind(role, src.id);
    update(next);
    select(role);
    setStatus(t(slots.find(s => s[0] === role)![1]) + " · " + cliNames[src.id]);
  }

  const dragProps = (src: Source) => ({
    draggable: true,
    "data-dragging": drag?.id === src.id && drag.from === src.from,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = src.from ? "move" : "copy";
      e.dataTransfer.setData("application/x-studio-cli", src.id);
      setDrag(src);
    },
    onDragEnd: () => { setDrag(undefined); setOver(undefined); }
  });
  const review = active.reviewer;
  const mode = !review.enabled ? "off" : review.reviewMode ?? "auto";
  function chooseMode(value: string) {
    const cliId = allowed(review.cliId, "reviewer") ? review.cliId :
      assignable.find(c => allowed(c.id, "reviewer") && c.id !== active.executor.cliId)?.id ??
      assignable.find(c => allowed(c.id, "reviewer"))?.id;
    if (!cliId && value !== "off") return;
    update({ reviewer: { ...roles.reviewer, ...(value !== "off" && cliId && cliId !== roles.reviewer.cliId
      ? { cliId, model: undefined, effort: undefined, onExhausted: "skip", fallbackModel: undefined } : {}),
      enabled: value !== "off", reviewMode: value === "always" ? "always" : "auto" } });
  }

  const chip = (c: CliStatus) => {
    const available = assignable.includes(c);
    const timedOut = available && c.state === "timeout";
    const source = c.id === "claude-code" ? "Claude Code · Anthropic" : c.id === "agy-claude" ? "Claude AGY · Antigravity" : undefined;
    const draggable = available && canDrag({ id: c.id });
    const low = atQuotaLimit(c.id, quota, selected === "coordinator" ? 0 : active[selected].thresholdPercent);
    return <button type="button" className="sp-cli-chip" data-id={c.id} key={c.id}
      {...(draggable ? dragProps({ id: c.id }) : {})}
      title={timedOut ? [source, t("探测超时")].filter(Boolean).join(" · ") : source}
      data-assignable={available} data-low={low} disabled={available && !draggable && !allowed(c.id, selected)}
      aria-pressed={available ? active[selected].cliId === c.id : undefined}
      onClick={() => available ? assign({ id: c.id }, selected) : manage(c.id)}>
      {draggable && <Icon name="grip" className="sp-drag-grip" size="sm" />}
      <AgentLogo agent={cliLogo(c.id)} monochrome={!available} size="md" />
      <span>{cliNames[c.id]}</span>
      {!available ? <Icon name="arrowRight" size="sm" /> :
        timedOut ? <Icon name="clock" size="sm" label={t("探测超时")} /> :
        low ? <Icon name="warning" size="sm" label={t("额度不足")} /> : <span className="sp-link-dot" />}
    </button>;
  };
  const group = (linked: boolean) => {
    const list = all.filter(c => c.linked === linked);
    return <section className="sp-cli-shelf">
      <div className="sp-shelf-label"><span>{t(linked ? "已连接" : "未连接")} · {list.length}</span>
        {linked && <button type="button" className="sp-mini-action" onClick={() => manage()}>{t("管理 CLI")} <Icon name="arrowRight" size="sm" /></button>}</div>
      <div className="sp-chip-list">{list.map(chip)}</div>
      {linked && !assignable.length && <p className="sp-access-hint">{t("请先在设置中连接可用的 CLI。")}</p>}
    </section>;
  };
  return <fieldset className="sp-role-board" aria-label={t("角色分工")}
    aria-description={t("拖入 CLI 分配角色，拖动角色可互换。也可先点角色，再选 CLI。")}>
    <div className="sp-slot-grid" aria-busy={scanning} data-dragging={!!drag}>
      {slots.map(([role, label, english], index) => {
        const source = { id: active[role].cliId, from: role };
        const neighbor = slots[index + 1];
        const draggable = canDrag(source);
        const target = drag && valid(drag, role);
        const preview = target && over === role;
        const swapping = drag?.from === role && over && valid(drag, over);
        const id = preview ? drag.id : swapping ? active[over].cliId : source.id;
        const off = muted(role) && !preview;
        return <Fragment key={role}>
          <button type="button" className="sp-role-slot" data-slot={role}
            {...(draggable ? dragProps(source) : {})}
            data-target={target} data-over={preview} data-muted={off} aria-pressed={selected === role}
            onClick={() => select(role)}
            onDragOver={e => {
              if (!target) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = drag.from ? "move" : "copy";
              setOver(role);
            }}
            onDragLeave={() => setOver(undefined)}
            onDrop={e => {
              e.preventDefault();
              if (drag) assign(drag, role);
              setDrag(undefined); setOver(undefined);
            }}>
            {target ? <Icon className="sp-drop-mark" name={preview ? "check" : drag.from ? "swap" : "drop"}/>
              : (draggable || (scanning && !off)) && <Icon className="sp-drag-grip" name="grip" />}
            <span className="sp-slot-label">{locale() === "en" ? label : t(label)} <span lang="en">{english}</span></span>
            <span className="sp-slot-logo" key={id}><AgentLogo agent={cliLogo(id)} size="lg" monochrome={off} /></span>
            <span className="sp-slot-name">{off ? t("已关闭") : cliNames[id]}</span>
          </button>
          {neighbor && <button type="button" className="sp-slot-swap" disabled={!valid(source, neighbor[0])}
            aria-label={t("交换{first}和{second}的 CLI", { first: t(label), second: t(neighbor[1]) })}
            onClick={() => assign(source, neighbor[0])}>
            <Icon name="swap" />
          </button>}
        </Fragment>;
      })}
    </div>
    <div className="sp-plan-row">
      <span>{t("协作策略")}</span>
      <div className="sp-theme-options" role="group" aria-label={t("协作策略")}>
        {([["off","直接执行"],["auto","按需评审"],["always","执行前评审"]] as const).map(([value,label]) =>
          <button type="button" key={value} aria-pressed={mode === value} onClick={() => chooseMode(value)}
            disabled={value !== "off" && !assignable.some(c => allowed(c.id, "reviewer"))}>{t(label)}</button>)}
      </div>
      <button type="button" className="sp-mini-action" onClick={showPolicy}>{t("额度与备用")} <Icon name="arrowRight" size="sm" /></button>
    </div>
    <p className="sp-access-hint" aria-live="polite">{t("由 {lead} 统筹，{strategy}，交给 {exec} 执行。", {
      lead: cliNames[active.coordinator.cliId], exec: cliNames[active.executor.cliId],
      strategy: mode === "off" ? t("跳过顾问") : t(mode === "auto" ? "{name} 按需评审" : "{name} 执行前评审", {name: cliNames[review.cliId]})
    })}</p>
    <span className="s-sr-only" role="status">{status}</span>
    {links.error ? <p role="alert">{t(links.error)}</p> : !links.data ? <p>{t("正在扫描…")}</p> : <>{group(true)}{group(false)}</>}
  </fieldset>;
}

function Threshold({ value = 2, onChange, label }: { value?: number; onChange: (n: number) => void; label: string }) {
  return <label className="sp-threshold"><span>{label}</span>
    <input aria-label={label} type="range" min="0" max="100" step="1" value={value} onChange={e => onChange(e.target.valueAsNumber)} />
    <output>{value}%</output>
  </label>;
}

export function QuotaPolicy({config, links, quota, update, manage}: Props) {
  const { roles, active, ready } = getBindings(config, links);
  const { reviewer, executor } = roles;
  const ids = executor.fallbackCliIds;
  const available = ready.filter(c => c.id !== active.executor.cliId && c.capabilities.roles.includes("executor"));
  const options = available.map(c => ({value: c.id, label: cliNames[c.id]}));
  const order = (next: string[]) => update({executor: {...executor, fallbackCliIds: next}});
  const fallbackModel = reviewer.fallbackModel ?? (reviewer.cliId === "agy-claude" ? config.claude.fallbackModel : "");
  return <fieldset className="sp-policy">
    <ClaudeQuotaSources quota={quota} linked={links.data?.clis.filter(c => c.linked).map(c => c.id) ?? []} manage={manage}/>
    <p className="sp-access-hint">{t("5H 或总额度达到设定值时启用备用方案。没有额度数据的 CLI 在返回限额错误时切换。")}</p>
    <h3>{t("执行")} · {cliNames[active.executor.cliId]}</h3>
    <Threshold label={t("执行额度阈值")} value={executor.thresholdPercent}
      onChange={thresholdPercent => update({executor: {...executor, thresholdPercent}})} />
    <div className="sp-policy-list">
      {ids.map((id, i) => {
        const low = atQuotaLimit(id, quota, executor.thresholdPercent);
        return <div key={id} className="sp-policy-order">
          <span>{i+1}</span><AgentLogo agent={cliLogo(id)} size="md" monochrome={false}/><span>{cliNames[id]}</span>
          <small>{!available.some(c => c.id === id) ? t("不可用") : low ? t("额度不足") : t("已就绪")}</small>
          <button type="button" className="sp-icon-btn" disabled={!i} aria-label={t("上移") + " " + cliNames[id]}
            onClick={() => { const next = ids.slice(); [next[i],next[i-1]] = [next[i-1],next[i]]; order(next); }}><Icon name="arrowUp" size="sm"/></button>
          <button type="button" className="sp-icon-btn" aria-label={t("移除") + " " + cliNames[id]}
            onClick={() => order(ids.filter(other => other !== id))}><Icon name="close" size="sm"/></button>
        </div>;
      })}
      {options.some(c => !ids.includes(c.value)) && <Select label={t("备用接力 CLI")} value=""
        options={[{value:"",label:t("添加备用 CLI")}, ...options.filter(c => !ids.includes(c.value))]}
        onChange={id => {if (id) order([...ids,id]);}}/>}
      <p className="sp-access-hint">{ids.length ? t("按顺序选择可用的备用 CLI，每轮最多接力一次。") : t("未设置备用 CLI，额度不足时暂停执行。")}</p>
    </div>
    <h3>{t("顾问")} · {active.reviewer.enabled ? cliNames[active.reviewer.cliId] : t("已关闭")}</h3>
    <Threshold label={t("顾问额度阈值")} value={reviewer.thresholdPercent}
      onChange={thresholdPercent => update({reviewer:{...reviewer,thresholdPercent}})}/>
    <div className="sp-setting-row">
      <span>{t("达到阈值后")}</span>
      <Select label={t("达到阈值后")} value={reviewer.onExhausted}
        options={([["skip","跳过顾问"],["downgrade","降级重试"],["ask","先询问我"]] as const).map(([value,label])=>({value,label:t(label)}))}
        onChange={value=>update({reviewer:{...reviewer,onExhausted:value as typeof reviewer.onExhausted}})}/>
    </div>
    {reviewer.onExhausted !== "skip" && <label className="sp-setting-row">
      <span>{t("顾问备用模型")}</span>
      <input className="s-input" value={fallbackModel} placeholder={t("输入模型名")} spellCheck={false}
        onChange={e=>update({reviewer:{...reviewer,fallbackModel:e.target.value}})}/>
    </label>}
  </fieldset>;
}
