import React, { useState, useEffect } from "react";
import DOMPurify from "dompurify";
import { WrapText, RefreshCw } from "lucide-react";
import { authApi } from "../../lib/api";

function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function CsvTable({ rawText }) {
  const rows = rawText
    .split("\n")
    .slice(0, 500)
    .map((r) => r.split(","));
  const headers = rows[0] || [];
  const bodyRows = rows.slice(1);

  return (
    <div className="overflow-x-auto font-sans">
      <table className="w-full border-collapse text-xs text-left">
        <thead>
          <tr className="bg-fog/60 border-b border-rule">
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

export default function TextViewer({ file }) {
  const [text, setText] = useState("");
  const [isTruncated, setIsTruncated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [renderMode, setRenderMode] = useState("raw");

  const isMarkdown = file.name.endsWith(".md") || file.name.endsWith(".markdown");
  const isCsv = file.name.endsWith(".csv");

  useEffect(() => {
    setIsLoading(true);
    const token = authApi.getToken();

    fetch(`/api/files/${file.id}/download`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        Range: "bytes=0-1048576", // First 1 MB
      },
    })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load text");
        if (file.size > 1048576) setIsTruncated(true);
        return res.text();
      })
      .then((data) => {
        setText(data);
        setIsLoading(false);
        if (isMarkdown || isCsv) {
          setRenderMode("formatted");
        }
      })
      .catch(() => {
        setIsLoading(false);
      });
  }, [file.id, file.size, isMarkdown, isCsv]);

  if (isLoading) {
    return (
      <div className="flex flex-col items-center gap-2 text-sheet/70">
        <RefreshCw className="w-6 h-6 animate-spin" />
        <span className="text-xs">Loading text preview...</span>
      </div>
    );
  }

  const lines = text.split("\n");

  return (
    <div className="w-full max-w-4xl h-[80vh] bg-sheet border border-rule rounded-panel flex flex-col shadow-lg overflow-hidden">
      {/* Viewer Header */}
      <div className="h-10 px-4 border-b border-rule flex items-center justify-between bg-fog/40 text-xs text-ink shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-slate">
            {lines.length} lines • {formatFileSize(file.size)}
          </span>
          {isTruncated && (
            <span className="text-[11px] text-marigold font-medium bg-marigold/10 px-1.5 py-0.5 rounded">
              Showing first 1 MB
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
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
                Raw Text
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setWrapLines((w) => !w)}
            className={`p-1 rounded text-xs flex items-center gap-1 border border-rule ${
              wrapLines ? "bg-fog text-ink" : "text-slate hover:bg-fog"
            }`}
            title="Toggle word wrap"
          >
            <WrapText className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Wrap</span>
          </button>
        </div>
      </div>

      {/* Viewer Content */}
      <div className="flex-1 overflow-auto p-4 font-mono text-xs text-ink">
        {renderMode === "formatted" && isMarkdown ? (
          <div
            className="prose prose-sm max-w-none text-ink font-sans leading-relaxed"
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(text) }}
          />
        ) : renderMode === "formatted" && isCsv ? (
          <CsvTable rawText={text} />
        ) : (
          <div className="flex select-text">
            {/* Line Numbers */}
            <div className="select-none pr-4 text-slate/40 text-right tabular-nums border-r border-rule/50 mr-4 shrink-0">
              {lines.map((_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            {/* Text lines */}
            <pre className={`flex-1 m-0 ${wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}>
              {text}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

