import { useEffect, useState } from "react";
import type { ExtensionsSnapshot } from "../types";
import { t } from "../i18n";
import { Drawer, Icon, LoadingLabel, Select } from "../ui";

export function ExtensionsDrawer({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<ExtensionsSnapshot>();
  const [source, setSource] = useState("");
  const [scan, setScan] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    void (async () => {
      try {
        const res = await fetch("/api/extensions", { signal: controller.signal });
        const result = await res.json();
        if (!res.ok || !Array.isArray(result.skills) || !Array.isArray(result.mcp)) throw new Error();
        if (!controller.signal.aborted) setData(result);
      } catch { if (!controller.signal.aborted) setFailed(true); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [scan]);
  const sources = [...new Set([...(data?.skills ?? []), ...(data?.mcp ?? [])].map(entry => entry.source))];
  return <Drawer open title={t("已安装 Skills 与 MCP")} onClose={onClose} className="sp-extensions"
    description={t("仅查看本机配置，不执行工具或修改文件。")}>
    <div className="sp-tool-row">
      <Select label={t("按来源筛选")} options={[{ value: "", label: t("全部来源") },
        ...sources.map(value => ({ value, label: value }))]} value={source} onChange={setSource} />
      <button type="button" className="sp-btn-ghost" disabled={loading} onClick={() => setScan(n => n + 1)}>
        <Icon name="refresh" size="sm" />{t("刷新")}
      </button>
    </div>
    {loading && <LoadingLabel>{t("正在加载")}</LoadingLabel>}
    {failed && <p className="sp-inline-error" role="alert">{t("无法读取扩展")}</p>}
    {data && (["skills", "mcp"] as const).map(group => {
      const entries = data[group].filter(entry => !source || entry.source === source);
      return <section key={group}>
        <h3 className="s-h3">{group === "skills" ? "Skills" : "MCP"} · {entries.length}</h3>
        {!entries.length && <p className="s-small s-muted">{t("未找到匹配项")}</p>}
        <ul>{entries.map(entry => <li className="sp-tool-row" key={entry.source + entry.name}>
          <span>{entry.name}{entry.command && <code>{entry.command}</code>}</span>
          <span className="s-small s-muted">{entry.source}</span>
        </li>)}</ul>
      </section>;
    })}
  </Drawer>;
}
