import { useEffect, useState } from "react";
import { t } from "../i18n";
import type { Diagnostics } from "../types";
import { Icon, LoadingLabel, Modal } from "../ui";

function markdown(data: Diagnostics) {
  return [
    "# Studio " + (data.studioVersion ?? "—"),
    "", "- OS · " + data.os.platform + " " + data.os.major, "- Node · " + data.nodeVersion,
    "", "## CLI", "",
    ...data.clis.map(cli => ["- " + cli.id, cli.state, cli.version ?? "—"].join(" · ")),
    "", "## " + t("角色分工"), "",
    ...Object.entries(data.roles).map(([role, slot]) => ["- " + role, slot.cliId, slot.model].join(" · ")),
    "", "## " + t("最近错误"), "",
    ...(data.errors.length ? data.errors.map(error => "- " + error.type + " · " + error.code) : [t("无")])
  ].join("\n");
}

export function FeedbackModal({ onClose }: { onClose: () => void }) {
  const [report, setReport] = useState("");
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState<boolean>();
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/diagnostics", { signal: controller.signal });
        if (!response.ok) throw new Error();
        const result = markdown(await response.json());
        if (!controller.signal.aborted) setReport(result);
      } catch { if (!controller.signal.aborted) setFailed(true); }
    })();
    return () => controller.abort();
  }, []);

  async function copy() {
    try { await navigator.clipboard.writeText(report); setCopied(true); }
    catch { setCopied(false); }
  }

  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([report], { type: "text/markdown;charset=utf-8" }));
    link.download = "studio-diagnostics.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  return <Modal open title={t("诊断与反馈")} onClose={onClose} className="sp-feedback"
    description={t("报告仅在本机生成，不会自动上传。打开 GitHub 时不会附带报告。")}
    footer={<>
      <button className="sp-btn-ink" disabled={!report} onClick={() => void copy()}>
        <Icon name="copy" size="sm" />{t("复制脱敏诊断")}
      </button>
      <button className="sp-btn-ghost" disabled={!report} onClick={download}>{t("下载本地 .md")}</button>
      <a className="sp-mini-action" href="https://github.com/JaneEric/triad-studio/issues" target="_blank" rel="noopener noreferrer">
        {t("前往 GitHub Issues")}<Icon name="arrowRight" size="sm" />
      </a>
    </>}>
    {failed ? <p role="alert" className="sp-inline-error">{t("无法生成诊断报告")}</p>
      : report ? <pre tabIndex={0}>{report}</pre> : <LoadingLabel>{t("正在加载")}</LoadingLabel>}
    {copied !== undefined && <p role="status">{t(copied ? "已复制到剪贴板" : "复制失败，请选择文本手动复制")}</p>}
  </Modal>;
}
