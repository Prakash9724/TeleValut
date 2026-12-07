import React, { useState, useEffect, useMemo } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import { WrapText, RefreshCw, Search, Download } from "lucide-react";
import { authApi, getDownloadUrl } from "../../lib/api";

const ONE_MB = 1024 * 1024;

function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < ONE_MB) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < ONE_MB * 1024) return `${(bytes / ONE_MB).toFixed(2)} MB`;
  return `${(bytes / (ONE_MB * 1024)).toFixed(2)} GB`;
}

function CsvTable({ rawText }) {
  const rows = rawText
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .slice(0, 500)
    .map((r) => r.split(","));
  const headers = rows[0] || [];
  const bodyRows = rows.slice(1);

  return (
    <div className="overflow-auto font-sans">
      <table className="w-full border-collapse text-xs text-left">
        <thead>
          <tr className="bg-fog/60 border-b border-rule sticky top-0">
            {headers.map((h, i) => (
              <th key={i} className="p-2 font-semibold text-slate border-r border-rule/40 last:border-r-0">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-rule/40">
          {bodyRows.map((row, rIdx) => (
            <tr key={rIdx} className="hover:bg-fog/20">
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="p-2 border-r border-rule/30 last:border-r-0 text-ink">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CODE_TOKEN_RE = /(\/\/[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:import|from|export|default|const|let|var|function|return|if|else|for|while|class|def|async|await|try|catch|true|false|null|None|True|False)\b|\b\d+(?:\.\d+)?\b)/g;

function highlightLineTokens(line, searchQ) {
  if (!line) return " ";
  const parts = line.split(CODE_TOKEN_RE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (searchQ && part.toLowerCase().includes(searchQ)) {
      return (
        <mark key={idx} className="bg-marigold/40 text-ink rounded-xs px-0.5">
          {part}
        </mark>
      );
    }
    if (part.startsWith("//") || part.startsWith("#")) {
      return (
        <span key={idx} className="text-slate/70 italic">
          {part}
        </span>
      );
    }
    if (part.startsWith('"') || part.startsWith("'")) {
      return (
        <span key={idx} className="text-emerald-700 dark:text-emerald-400">
          {part}
        </span>
      );
    }
    if (/^\d+(?:\.\d+)?$/.test(part)) {
      return (
        <span key={idx} className="text-amber-700 dark:text-amber-400">
          {part}
        </span>
      );
    }
    if (/^(import|from|export|default|const|let|var|function|return|if|else|for|while|class|def|async|await|try|catch|true|false|null|None|True|False)$/.test(part)) {
      return (
        <span key={idx} className="text-sky-700 dark:text-sky-400 font-semibold">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export default function TextViewer({ file }) {
  const [text, setText] = useState("");
  const [isTruncated, setIsTruncated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);
  const [wrapLines, setWrapLines] = useState(false);
  const [fontSize, setFontSize] = useState(12);
  const [searchQuery, setSearchQuery] = useState("");
  const [renderMode, setRenderMode] = useState("raw");

  const lowerName = (file.name || "").toLowerCase();
  const isMarkdown = lowerName.endsWith(".md") || lowerName.endsWith(".markdown");
  const isCsv = lowerName.endsWith(".csv");
  const isCode =
    (file.subtype || "").toLowerCase() === "code" ||
    /\.(json|js|jsx|ts|tsx|py|java|kt|css|html|xml|sql|sh|yaml|yml)$/.test(lowerName);

  useEffect(() => {
    setIsLoading(true);
    setErrorMsg(null);
    setIsTruncated(false);
    const token = authApi.getToken();

    fetch(`/api/files/${file.id}/download`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        Range: `bytes=0-${ONE_MB - 1}`,
      },
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if ((file.size || 0) > ONE_MB) setIsTruncated(true);
        return res.text();
      })
      .then((data) => {
        setText(data);
        setIsLoading(false);
        if (isMarkdown || isCsv) setRenderMode("formatted");
        else setRenderMode("raw");
      })
      .catch((err) => {
        setErrorMsg(err?.message || "Failed to load text preview");
        setIsLoading(false);
      });
  }, [file.id, file.size, isMarkdown, isCsv]);

  const sanitizedMarkdownHtml = useMemo(() => {
    if (!isMarkdown || renderMode !== "formatted") return "";
    const parsed = marked.parse(text || "");
    return DOMPurify.sanitize(typeof parsed === "string" ? parsed : "");
  }, [isMarkdown, renderMode, text]);

  if (isLoading) {
    return (
      <div className="flex flex-col items-center gap-2 text-sheet/70">
        <RefreshCw className="w-6 h-6 animate-spin" />
        <span className="text-xs">Loading text preview...</span>
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="bg-sheet border border-rule rounded-panel p-6 max-w-sm text-center text-ink">
        <p className="text-xs text-fault mb-3">{errorMsg}</p>
        <a
          href={getDownloadUrl(file.id)}
          download={file.name}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-ink text-sheet text-xs rounded-btn"
        >
          <Download className="w-3.5 h-3.5" />
          Download full file
        </a>
      </div>
    );
  }

  const lines = text.split("\n");
  const lowerSearch = searchQuery.trim().toLowerCase();
  const matchingLines = lowerSearch
    ? lines.reduce((acc, l, idx) => (l.toLowerCase().includes(lowerSearch) ? acc + 1 : acc), 0)
    : 0;

  return (
    <div className="w-full max-w-4xl h-[80vh] bg-sheet border border-rule rounded-panel flex flex-col shadow-lg overflow-hidden text-ink">
      {/* Viewer Header */}
      <div className="px-3 py-2 border-b border-rule flex flex-wrap items-center justify-between gap-2 bg-fog/50 text-xs shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-slate tabular-nums">
            {lines.length} lines • {formatFileSize(file.size)}
          </span>
          {isTruncated && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-marigold font-medium bg-marigold/15 px-1.5 py-0.5 rounded">
                Showing first 1 MB
              </span>
              <a
                href={getDownloadUrl(file.id)}
                download={file.name}
                className="text-[11px] underline text-ink hover:opacity-80"
              >
                Download full file
              </a>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative flex items-center">
            <Search className="w-3 h-3 text-slate absolute left-2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search text..."
              aria-label="Search text content"
              className="h-7 pl-6 pr-2 w-32 sm:w-40 bg-sheet border border-rule rounded text-xs outline-none"
            />
          </div>
          {lowerSearch && (
            <span className="text-[11px] text-slate tabular-nums">{matchingLines} match(es)</span>
          )}

          <div className="flex items-center border border-rule rounded overflow-hidden">
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.max(10, s - 1))}
              aria-label="Decrease font size"
              className="px-1.5 py-0.5 text-[11px] hover:bg-fog"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => setFontSize((s) => Math.min(20, s + 1))}
              aria-label="Increase font size"
              className="px-1.5 py-0.5 text-[11px] border-l border-rule hover:bg-fog"
            >
              A+
            </button>
          </div>

          {(isMarkdown || isCsv) && (
            <div className="flex items-center border border-rule rounded-btn overflow-hidden">
              <button
                type="button"
                onClick={() => setRenderMode("formatted")}
                className={`px-2 py-0.5 text-xs ${
                  renderMode === "formatted" ? "bg-ink text-sheet font-medium" : "text-slate hover:bg-fog"
                }`}
              >
                Formatted
              </button>
              <button
                type="button"
                onClick={() => setRenderMode("raw")}
                className={`px-2 py-0.5 text-xs ${
                  renderMode === "raw" ? "bg-ink text-sheet font-medium" : "text-slate hover:bg-fog"
                }`}
              >
                Raw
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setWrapLines((w) => !w)}
            className={`px-2 py-0.5 rounded text-xs flex items-center gap-1 border border-rule ${
              wrapLines ? "bg-ink text-sheet border-ink" : "text-slate hover:bg-fog"
            }`}
            title="Toggle word wrap"
          >
            <WrapText className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Wrap</span>
          </button>
        </div>
      </div>

      {/* Viewer Content */}
      <div className="flex-1 overflow-auto p-4 font-mono text-ink" style={{ fontSize: `${fontSize}px` }}>
        {renderMode === "formatted" && isMarkdown ? (
          <div
            className="prose prose-sm max-w-none text-ink font-sans leading-relaxed"
            dangerouslySetInnerHTML={{ __html: sanitizedMarkdownHtml }}
          />
        ) : renderMode === "formatted" && isCsv ? (
          <CsvTable rawText={text} />
        ) : (
          <div className="flex select-text">
            <div className="select-none pr-4 text-slate/45 text-right tabular-nums border-r border-rule/50 mr-4 shrink-0">
              {lines.map((_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <div className={`flex-1 m-0 ${wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}>
              {lines.map((line, idx) => (
                <div key={idx}>
                  {isCode || lowerSearch ? highlightLineTokens(line, lowerSearch) : line || " "}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
