import React, { useEffect, useState } from "react";
import { FileArchive, Folder, FileText, Download, RefreshCw } from "lucide-react";
import { driveApi, getDownloadUrl } from "../../lib/api";
import { formatBytes } from "../../lib/formatters";

export default function ArchiveViewer({ file }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState(null);

  const isZip =
    (file.name || "").toLowerCase().endsWith(".zip") ||
    (file.mime_type || "").toLowerCase().includes("zip");

  useEffect(() => {
    if (!isZip) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    driveApi
      .getArchiveContents(file.id, { signal: controller.signal })
      .then((res) => {
        setData(res);
        setLoading(false);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setErrorMsg(err?.message || "Unable to read archive contents");
        setLoading(false);
      });
    return () => controller.abort();
  }, [file.id, isZip]);

  return (
    <div className="w-full max-w-2xl bg-sheet border border-rule rounded-panel shadow-xl text-ink overflow-hidden flex flex-col max-h-[80vh]">
      <div className="p-4 border-b border-rule flex items-center justify-between bg-fog/60">
        <div className="flex items-center gap-3 min-w-0">
          <FileArchive className="w-6 h-6 text-slate shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold truncate">{file.name}</h3>
            <p className="text-xs text-slate tabular-nums">
              {formatBytes(file.size)}
              {data ? ` • ${data.total_entries} entries` : ""}
            </p>
          </div>
        </div>
        <a
          href={getDownloadUrl(file.id)}
          download={file.name}
          className="px-3 py-1.5 bg-ink text-sheet rounded-btn text-xs font-medium flex items-center gap-1.5 hover:opacity-90 shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download</span>
        </a>
      </div>

      {!isZip ? (
        <div className="p-8 text-center text-xs text-slate">
          Read-only contents preview is available for ZIP archives. Download the archive to inspect {file.name}.
        </div>
      ) : loading ? (
        <div className="p-8 flex flex-col items-center gap-2 text-slate text-xs">
          <RefreshCw className="w-5 h-5 animate-spin" />
          <span>Reading ZIP central directory...</span>
        </div>
      ) : errorMsg ? (
        <div className="p-8 text-center text-xs text-slate">{errorMsg}</div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-rule text-xs">
          {(data?.entries || []).map((entry, i) => (
            <div key={i} className="px-4 py-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                {entry.is_dir ? (
                  <Folder className="w-3.5 h-3.5 text-slate shrink-0" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-slate shrink-0" />
                )}
                <span className="truncate font-mono">{entry.name}</span>
              </div>
              {!entry.is_dir && (
                <span className="text-slate tabular-nums shrink-0">{formatBytes(entry.size)}</span>
              )}
            </div>
          ))}
          {data?.truncated && (
            <div className="px-4 py-2 text-center text-[11px] text-slate">
              Showing first 500 entries of {data.total_entries}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
