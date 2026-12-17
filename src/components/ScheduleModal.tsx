import { useRef, useState, type RefObject, type FormEvent } from "react";
import { cliNames } from "../../server/routing";
import { locale, systemText, t } from "../i18n";
import type { CliStatus, Schedule, ProjectSummary } from "../types";
import { Modal, Icon, Select } from "../ui";

interface Props {
  cwd: string;
  projects: ProjectSummary[];
  executor: string;
  task?: Schedule;
  onChange: (id: string, task?: Schedule, reveal?: boolean) => void;
  clis?: CliStatus[];
  onClose: () => void;
}

export const statuses = { idle: "等待执行", completed: "已完成", failed: "失败", missed: "已错过", running: "运行中" } as const;
const time = (iso: string) => new Date(iso).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" });

function ScheduleForm({ current, cwd, clis, projects, executor, nameRef, busy, save, cancel }: Pick<Props, "cwd" | "clis" | "projects" | "executor"> & {
  nameRef: RefObject<HTMLInputElement | null>;
  current?: Schedule;
  busy: boolean;
  save: (data: object) => void;
  cancel: () => void;
}) {
  const [cron, setCron] = useState(!!current?.cron);
  const [chosen, setChosen] = useState(current?.cliId);
  const [folder, setFolder] = useState(current?.cwd ?? cwd);
  const [choosing, setChoosing] = useState(false);
  const [folderError, setFolderError] = useState(false);
  async function chooseFolder() {
    setChoosing(true);
    setFolderError(false);
    try {
      const res = await fetch("/api/projects/choose", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"
      });
      const result = await res.json();
      if (!res.ok || !result.ok) throw new Error();
      if (result.cwd) setFolder(result.cwd);
    } catch { setFolderError(true); }
    finally { setChoosing(false); }
  }
  const linked = clis?.filter(cli => cli.linked).map(cli => cli.id);
  const available = linked?.length ? linked : ["codex", "agy-gemini", "agy-claude"];
  const cliId = chosen ?? (available.includes(executor) || !clis ? executor : available[0]);
  const ids = available.includes(cliId) ? available : [cliId, ...available];

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const write = fields.has("write");
    save({ name: fields.get("name"), cwd: fields.get("cwd"), prompt: fields.get("prompt"), cliId,
      ...(cron ? { cron: fields.get("cron") } : { intervalMinutes: Number(fields.get("intervalMinutes")) }),
      write, confirmWrite: write });
  }

  return <form onSubmit={submit}>
    <fieldset className="sp-schedule-form" disabled={busy || choosing}>
      <label>{t("任务名称")}<input className="s-input" name="name" ref={nameRef} required maxLength={100} defaultValue={current?.name} /></label>
      <div className="sp-folder-row">
        <label>{t("项目目录")}<input className="s-input" list="schedule-projects" name="cwd" required spellCheck={false}
          value={folder} onChange={event => setFolder(event.target.value)} placeholder="~/Documents/…" /></label>
        <datalist id="schedule-projects">{projects.map(project =>
          <option key={project.id} value={project.cwd}>{project.name}</option>)}</datalist>
        <button type="button" className="sp-btn-ghost" onClick={chooseFolder}><Icon name="folder" size="sm"/>{t("选择文件夹")}</button>
      </div>
      {folderError && <p role="alert" className="sp-inline-error">{t("无法打开文件夹选择器")}</p>}
      <div className="sp-tool-row">
        <span>{t("执行 CLI")}</span>
        <Select label={t("执行 CLI")} value={cliId} onChange={setChosen}
          options={ids.map(value => ({ value, label: cliNames[value] }))} />
      </div>
      <div className="sp-tool-row">
        <span>{t("执行周期")}</span>
        <Select label={t("执行周期")} value={cron ? "cron" : "interval"} onChange={mode => setCron(mode === "cron")}
          options={[{ value: "interval", label: t("固定间隔") }, { value: "cron", label: "Cron" }]} />
      </div>
      {cron ? <label key="cron">{t("五字段 Cron（本机时间）")}
        <input className="s-input s-input--mono" name="cron" required maxLength={160} defaultValue={current?.cron || "0 9 * * 1-5"} />
      </label> : <label key="interval">{t("间隔（分钟）")}
        <input className="s-input" name="intervalMinutes" type="number" required min={1} max={5256000} defaultValue={current?.intervalMinutes ?? 60} />
      </label>}
      <label>{t("提示词")}<textarea className="s-input" name="prompt" required rows={4} maxLength={64000} defaultValue={current?.prompt} /></label>
      <label className="sp-write-access"><input type="checkbox" name="write" />{t("我授权此任务读写项目文件")}</label>
      <p className="s-small s-muted">{current?.write ? t("保存时需重新授权，否则将改为只读。") : t("默认只读，不继承全局自动批准。")}</p>
      <div className="sp-tool-actions">
        <button type="button" className="sp-btn-ghost" onClick={cancel}>{t("取消")}</button>
        <button type="submit" className="sp-btn-ink">{t(current ? "保存修改" : "创建任务")}</button>
      </div>
    </fieldset>
  </form>;
}

export function ScheduleModal({ task, cwd, projects, executor, clis, onClose, onChange }: Props) {
  const [editing, setEditing] = useState<Schedule>();
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const missed = task?.status === "missed";
  const url = task ? "/" + task.id : "";

  async function change(method: string, suffix: string, data?: object, reveal = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/schedules" + suffix, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
      });
      const result = await res.json();
      if (!res.ok) {
        setError(systemText(result.error || t("操作失败，请重试。")));
        return;
      }
      if (method === "DELETE" && task) onChange(task.id);
      else onChange(result.schedule.id, result.schedule, reveal);
      if (reveal || method === "DELETE") onClose();
    } catch { setError(t("操作失败，请重试。")); }
    finally { setBusy(false); }
  }

  return <Modal open title={<span className="sp-schedule-heading"><Icon name="clock"/>{t("定时任务")}</span>}
    initialFocusRef={nameRef} onClose={() => { if (!busy) onClose(); }} className="sp-schedules">
    {(!task || editing) ? <ScheduleForm cwd={cwd} projects={projects} executor={executor}
      nameRef={nameRef} clis={clis} current={editing} busy={busy}
      save={data => void change(task ? "PUT" : "POST", url, data, true)}
      cancel={() => { if (editing) { setEditing(undefined); setError(""); } else onClose(); }} /> :
      <article className="sp-schedule">
        <div className="sp-tool-row"><h3 className="s-h3">{task.name}</h3>
          <span className="sp-access-tag" data-write={task.write}>{t(task.write ? "读写" : "只读")}</span>
        </div>
        <p>{cliNames[task.cliId]} · {task.cron || t("每 {n} 分钟", { n: task.intervalMinutes! })} · {t(task.enabled || task.status === "running" ? statuses[task.status] : "已暂停")}</p>
        <p className="s-small s-muted">{task.cwd}</p>
        <p className="sp-schedule-prompt">{task.prompt}</p>
        {task.enabled && <p className="s-small">{t(missed ? "错过时间" : "下次执行")} · {time(task.nextRunAt)}</p>}
        {task.lastRunAt && <p className="s-small s-muted">{t("上次执行")} · {time(task.lastRunAt)} {task.lastError}</p>}
        {task.consecutiveFailures >= 3 && <p role="alert" className="sp-inline-error">{t("连续失败 3 次，任务已自动暂停。")}</p>}
        {missed && <p className="s-small">{t("补跑一次或忽略后恢复调度。")}</p>}
        <p className="s-small s-muted">{t("并发上限 2 · 单次限时 10 分钟")}</p>
        <fieldset className="sp-tool-actions" disabled={busy || task.status === "running"}>
          {deleting ? <>
            <button className="sp-btn-ghost" onClick={() => setDeleting(false)}>{t("取消")}</button>
            <button className="sp-btn-ink" onClick={() => void change("DELETE", url)}>{t("确认删除")}</button>
          </> : <>
            <button className="sp-btn-ghost" onClick={() => void change("POST", url + "/run")}>
              <Icon name="play" size="sm" />{t(missed ? "立即补跑" : "立即运行")}
            </button>
            {missed ? <button className="sp-mini-action" onClick={() => void change("PUT", url, { ignoreMissed: true })}>{t("忽略")}</button>
              : <button className="sp-mini-action" onClick={() => void change("PUT", url, { enabled: !task.enabled })}>{t(task.enabled ? "暂停" : "恢复")}</button>}
            <button className="sp-mini-action" onClick={() => { setEditing(task); setError(""); }}>{t("编辑")}</button>
            <button className="sp-mini-action" onClick={() => setDeleting(true)}>{t("删除")}</button>
          </>}
        </fieldset>
      </article>}
    {error && <p className="sp-inline-error" role="alert">{error}</p>}
  </Modal>;
}
