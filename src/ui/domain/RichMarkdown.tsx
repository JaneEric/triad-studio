import { t } from "../../i18n";
import React, { useEffect, useRef, useState } from "react";
import { AppendedText } from "./AppendedText";
import { Icon } from "../primitives/Icons";

interface RichMarkdownProps {
  markdown: string;
  fresh?: boolean;
  live?: boolean;
}

function CopyCodeButton({ text }: { text: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  const request = useRef(0);
  useEffect(() => () => { request.current++; window.clearTimeout(timer.current); }, []);
  const copy = async () => {
    const id = ++request.current;
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      if (id !== request.current) return;
      setStatus("copied");
      timer.current = window.setTimeout(() => setStatus("idle"), 2500);
    } catch {
      if (id === request.current) setStatus("failed");
    }
  };
  return <>
    <button type="button" className="md-copy-btn" onClick={copy}>
      <Icon name={status === "copied" ? "check" : "copy"} size="sm" />
      {status === "copied" ? t("已复制") : status === "failed" ? t("重试") : t("复制")}
    </button>
    <span className={status === "failed" ? "s-caption" : "s-sr-only"} role="status">
      {status === "failed" ? t("请选中代码手动复制") : status === "copied" ? t("已复制到剪贴板") : ""}
    </span>
  </>;
}

function inlineNodes(text: string, live: boolean, fresh: boolean): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const re = /`[^`\n]+`|\*\*[^*]+\*\*|\[[^\]\n]+\]\((?:<[^>\n]+>|[^)\n]+)\)|\n/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  const plain = (value: string) => live ? <AppendedText key={`text-${k++}`} text={value} fresh={fresh} /> : value;

  while ((match = re.exec(text)) !== null) {
    if (match.index > last) {
      tokens.push(plain(text.slice(last, match.index)));
    }
    const seg = match[0];
    if (seg === "\n") {
      tokens.push(<br key={k++} />);
    } else if (seg.startsWith("`")) {
      tokens.push(
        <code key={k++} className="md-inline-code">
          {seg.slice(1, -1)}
        </code>
      );
    } else if (seg.startsWith("**")) {
      tokens.push(<strong key={k++}>{inlineNodes(seg.slice(2, -2), live, fresh)}</strong>);
    } else if (seg.startsWith("[")) {
      const lm = seg.match(/^\[([^\]]+)\]\((.+)\)$/);
      if (lm) {
        const href = lm[2].replace(/^<(.+)>$/, "$1");
        const isSafe = /^https?:\/\//i.test(href);
        tokens.push(
          isSafe ? (
            <a key={k++} className="md-link" href={href} target="_blank" rel="noreferrer">
              {lm[1]}
            </a>
          ) : (
            <code key={k++} className="md-inline-code">
              {lm[1]}
            </code>
          )
        );
      } else {
        tokens.push(seg);
      }
    }
    last = match.index + seg.length;
  }

  if (last < text.length) {
    tokens.push(plain(text.slice(last)));
  }
  return tokens;
}

function tableStart(lines: string[], i: number) {
  const separator = lines[i + 1]?.trim();
  return lines[i].includes("|") && separator?.includes("|") &&
    /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/.test(separator);
}

function parseRow(row: string): string[] {
  const cells = [""];
  // A pipe inside inline code or escaped by the author is part of the cell.
  for (const [token] of row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").matchAll(/`[^`]*`|\\\||\||[^`\\|]+|./gu)) {
    if (token === "|") cells.push("");
    else cells[cells.length - 1] += token === "\\|" ? "|" : token;
  }
  return cells.map(cell => cell.trim());
}

const fenceStart = /^(`{3,}|~{3,})(.*)$/;
const rule = /^(-{3,}|\*{3,}|_{3,})$/;
const ordered = /^(\d{1,9})[.)]\s+/;

/** Shared by live and saved replies from every role. */
export function RichMarkdown({ markdown, live = false, fresh = false }: RichMarkdownProps) {
  const source = markdown.replace(/\r\n/g, "\n");
  const [revision, setRevision] = useState(() => ({ source, start: fresh ? 0 : Infinity }));
  if (source !== revision.source) {
    const size = source.length - revision.source.length;
    const appended = size > 0 && size <= 180 && source.startsWith(revision.source);
    setRevision({ source, start: appended ? revision.source.length : Infinity });
  }
  const animateText = live || (fresh && source.length <= 180);
  const lines = source.split("\n");
  let offset = 0;
  const starts = lines.map(line => { const start = offset; offset += line.length + 1; return start; });
  const elements: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const isNew = starts[i] >= revision.start;
    const renderInline = (text: string) => inlineNodes(text, animateText, isNew);
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(fenceStart);
    if (fence) {
      const lang = fence[2].trim() || "text";
      const end = new RegExp("^" + fence[1][0] + "{" + fence[1].length + ",}$");
      i++;
      const codeLines: string[] = [];
      while (i < lines.length && !end.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const codeText = codeLines.join("\n");
      elements.push(
        <div key={key++} className="md-code-block">
          <div className="md-code-head">
            <span className="md-code-lang">{lang}</span>
            <CopyCodeButton text={codeText} />
          </div>
          <pre className="md-code-pre">
            <code>{animateText ? <AppendedText text={codeText} fresh={isNew} /> : codeText}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Horizontal rule
    if (rule.test(trimmed)) {
      elements.push(<hr key={key++} className="md-hr" />);
      i++;
      continue;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const content = renderInline(hMatch[2]);
      if (level === 1) elements.push(<h2 key={key++} className="md-h1">{content}</h2>);
      else if (level === 2) elements.push(<h3 key={key++} className="md-h2">{content}</h3>);
      else if (level === 3) elements.push(<h4 key={key++} className="md-h3">{content}</h4>);
      else elements.push(<h5 key={key++} className="md-h4">{content}</h5>);
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      elements.push(
        <blockquote key={key++} className="md-quote">
          {renderInline(qLines.join("\n"))}
        </blockquote>
      );
      continue;
    }

    // Markdown Table
    if (tableStart(lines, i)) {
      const headers = parseRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      elements.push(
        <div key={key++} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {headers.map((h, idx) => (
                  <th key={idx}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => (
                    <td key={cIdx}>{renderInline(r[cIdx] ?? "")}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      elements.push(
        <ul key={key++} className="md-ul">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    const firstItem = trimmed.match(ordered);
    if (firstItem) {
      const items: string[] = [];
      while (i < lines.length && ordered.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(ordered, ""));
        i++;
      }
      elements.push(
        <ol key={key++} className="md-ol" start={Number(firstItem[1])}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph
    const pLines: string[] = [trimmed];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("#") &&
      !fenceStart.test(lines[i].trim()) &&
      !rule.test(lines[i].trim()) &&
      !tableStart(lines, i) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !ordered.test(lines[i].trim())
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    elements.push(
      <p key={key++} className="md-p">
        {renderInline(pLines.join("\n"))}
      </p>
    );
  }

  return (
    <div className="md-root" data-live={live}>
      {elements}
    </div>
  );
}
