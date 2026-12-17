import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { cliLogo, cliNames, resolveRoleBindings, slotFor } from "../../server/routing";
import { t, type Message } from "../i18n";
import { modelsForCli, type CliStatus, type ModelsCatalog, type StudioConfig, type TurnOverride } from "../types";
import { AgentLogo, Icon, Select } from "../ui";

export interface ComposerModelContext {
  config: StudioConfig;
  models?: ModelsCatalog;
  linkedClis?: CliStatus[];
  loadModelOptions: () => void;
  error?: Message;
}

interface Props extends ComposerModelContext {
  disabled: boolean;
  override?: TurnOverride;
  onChange: (override?: TurnOverride) => void;
}

const levels: Record<string, [Message, Message]> = {
  low: ["低", "适合简单问答和小改动。"],
  medium: ["中", "兼顾速度和推理深度。"],
  high: ["高", "适合多步骤任务和调试。"],
  xhigh: ["极高", "深入分析复杂问题和边界情况。"],
  max: ["最高", "仔细权衡方案并检查结果。"],
  ultra: ["超高", "用于最棘手的任务，耗时更长。"]
};
const levelName = (effort: string) => Object.hasOwn(levels, effort) ? t(levels[effort][0]) : effort;

function EffortSlider({ efforts, value, onChange }: {
  efforts: string[]; value: string; onChange: (effort: string) => void;
}) {
  const hint = useId();
  const rail = useRef<HTMLDivElement>(null);
  const last = efforts.length - 1;
  const index = efforts.indexOf(value);
  const position = (i: number) => last ? 100 * i / last + "%" : "50%";
  function choose(i: number) {
    const next = efforts[Math.max(0, Math.min(last, i))];
    if (next !== value) onChange(next);
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = rail.current!.getBoundingClientRect();
    choose(Math.round((event.clientX - rect.left) / rect.width * last));
  }
  return <div className="sp-effort">

    <div className="sp-effort-slider" role="slider" tabIndex={0} aria-label={t("推理强度")}
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={index} aria-valuetext={levelName(value)}
      aria-describedby={hint} aria-disabled={!last}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag(event);
      }}
      onPointerMove={drag} onPointerUp={drag}
      onKeyDown={event => {
        const next: Record<string, number> = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last };
        if (!Object.hasOwn(next, event.key)) return;
        event.preventDefault();
        choose(next[event.key]);
      }}>
      <div className="sp-effort-rail" ref={rail}>
        <div className="sp-effort-progress" style={{ width: position(index) }} />
        {efforts.map((level, i) => <span key={level} className="sp-effort-tick" data-active={i === index}
          data-filled={i <= index} style={{ left: position(i) }} aria-hidden="true" />)}
        <span className="sp-effort-knob" style={{ left: position(index) }} />
      </div>
    </div>
    <div id={hint} className="s-sr-only">{levels[value] ? t(levels[value][1]) : levelName(value)}</div>
  </div>;
}

export function ComposerModelPicker({
  config, models, linkedClis, error, loadModelOptions, disabled, override, onChange
}: Props) {
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const roles = linkedClis ? resolveRoleBindings(config, linkedClis) : config.resolvedRoles ?? resolveRoleBindings(config);
  const available = (linkedClis ?? []).filter(cli => cli.linked && cli.state === "ready" &&
    Object.hasOwn(cliNames, cli.id) && cli.capabilities?.roles?.includes("executor") !== false);
  const cliId = override?.executorCliId ?? roles.executor.cliId;
  const cli = available.find(item => item.id === cliId);
  const slot = slotFor(config, cliId, roles.executor);
  const options = modelsForCli(cliId, models, config);
  const model = override?.model ?? slot.model;
  const selected = options.find(item => item.value === model);
  const efforts = cli?.capabilities?.effort === false ? [] : selected?.efforts ?? [];
  const effort = override?.effort ?? slot.effort;
  const current = effort && efforts.includes(effort) ? effort : efforts[0];
  const canReview = available.length > 1 && available.some(item => item.id === roles.reviewer.cliId);
  const reviewer = override?.skipReviewer === undefined ? roles.reviewer.enabled : !override.skipReviewer;
  const modelTitle = selected?.label || model || t("CLI 默认");
  const caption = [cliNames[cliId], modelTitle].join(" · ");
  const level = levelName(current || (!models && effort) || t("默认"));
  const hint = error ?? (!linkedClis || !models ? "正在读取配置" :
    cli ? "由 CLI 自动调节" : "请先在设置中连接可用的 CLI。");

  function chooseExecutor(nextId: string, nextModel?: string, nextEffort?: string) {
    const next = slotFor(config, nextId, roles.executor);
    const choices = modelsForCli(nextId, models, config);
    const option = choices.find(item => item.value === (nextModel ?? next.model)) ?? choices[0];
    const supported = available.find(item => item.id === nextId)?.capabilities?.effort === false ? [] : option?.efforts ?? [];
    const preferred = nextEffort ?? (nextId === cliId ? current : next.effort);
    onChange({
      executorCliId: nextId, model: option?.value,
      effort: preferred && supported.includes(preferred) ? preferred : supported[0],
      skipReviewer: override?.skipReviewer
    });
  }

  useLayoutEffect(() => {
    const anchor = trigger.current;
    const popover = panel.current;
    if (!open || !anchor || !popover) return;
    let active = true;
    const cleanup = autoUpdate(anchor, popover, () => {
      void computePosition(anchor, popover, {
        placement: "top-start", strategy: "fixed",
        middleware: [offset(({placement}) => {
          const bar = anchor.closest("form")?.getBoundingClientRect();
          return placement.startsWith("top") && bar ? 8 + Math.max(0, anchor.getBoundingClientRect().top - bar.top) : 8;
        }), flip({ padding: 8 }), shift({ padding: 8 }),
          size({ padding: 8, apply({ availableHeight }) { popover.style.maxHeight = availableHeight + "px"; } })]
      }).then(({ x, y }) => {
        if (!active) return;
        Object.assign(popover.style, { left: x + "px", top: y + "px", visibility: "visible" });
        if (document.activeElement === anchor) popover.querySelector<HTMLElement>("[role=slider], .sp-picker-title")?.focus({ preventScroll: true });
      });
    });
    const outside = (event: Event) => {
      const node = event.target as HTMLElement;
      // Select mounts its listbox in a separate portal.
      if (!anchor.contains(node) && !popover.contains(node) && !node.closest("[role=listbox]")) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      active = false;
      cleanup();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, [open, details]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return <>
    <button type="button" ref={trigger} className="sp-composer-model" disabled={disabled}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? id : undefined}
      aria-label={t("本轮模型与推理强度") + " · " + caption} data-tip={caption}
      onKeyDown={event => { if (event.key === "Escape") close(); }}
      onClick={() => {
        if (!open) { setDetails(false); loadModelOptions(); }
        setOpen(!open);
      }}>
      <AgentLogo agent={cliLogo(cliId)} size="sm" /><span>{caption}</span>{override && <i className="sp-override" aria-hidden="true"/>}<Icon name="chevronDown" size="sm" />
    </button>
    {open && createPortal(<div className="s-ui s-float sp-model-picker" ref={panel}
      role="dialog" id={id} aria-label={t("本轮模型与推理强度")}
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); close(); } }}>
      <div className="sp-picker-top">
        <button type="button" className="sp-icon-btn sp-review-switch" role="switch" aria-label={t("本轮顾问评审")}
          data-tip={t("本轮顾问评审") + " · " + (reviewer ? cliNames[roles.reviewer.cliId] : t("已关闭"))}
          aria-checked={reviewer} disabled={!canReview && !reviewer}
          onClick={() => onChange({ ...override, skipReviewer: reviewer })}>
          <Icon name="layers" />
        </button>
        <button type="button" className="sp-picker-title" aria-expanded={details} onClick={() => setDetails(!details)}>
          <strong key={level} aria-live="polite">{level}</strong>
          <span><span>{modelTitle === t("CLI 默认") ? cliNames[cliId] : modelTitle}</span><Icon name="chevronDown" size="sm"/></span>
        </button>
        <button type="button" className="sp-icon-btn" aria-label={t("重置为默认")} data-tip={t("重置为默认")}
          onClick={() => onChange()}><Icon name="refresh" /></button>
      </div>
      {cli && current ? <EffortSlider efforts={efforts} value={current} onChange={next => chooseExecutor(cliId, model, next)} />
        : <div className="sp-effort-hint" role="status">{t(hint)}</div>}
      {(details || !cli || !current) && <div className="sp-picker-fields">
        <span>{t("执行 CLI")}</span>
        <Select label={t("执行 CLI")} value={cli?.id ?? ""} disabled={!available.length}
          options={[...(!cli ? [{ value: "", label: t("请选择可用 CLI") }] : []),
            ...available.map(item => ({ value: item.id, label: cliNames[item.id] }))]}
          onChange={next => chooseExecutor(next)} />
        <span>{t("模型")}</span>
        <Select label={t("模型")} value={cli && model ? model : ""} disabled={!cli || !options.length}
          options={cli && model ? options : [{ value: "", label: t("CLI 默认") }, ...options]}
          onChange={next => chooseExecutor(cliId, next)} />
      </div>}
    </div>, document.body)}
  </>;
}
