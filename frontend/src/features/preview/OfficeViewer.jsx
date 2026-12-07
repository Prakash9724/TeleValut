import React, { useEffect, useState, lazy, Suspense } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { driveApi, getDownloadUrl } from "../../lib/api";
import { FileTypeIcon } from "../media/FileTypeIcon";
import { formatBytes } from "../../lib/formatters";

const PdfViewer = lazy(() => import("./PdfViewer"));

export default function OfficeViewer({ file }) {
  const [status, setStatus] = useState({ checked: false, available: false, reason: "" });

  useEffect(() => {
    const controller = new AbortController();
    driveApi
      .getOfficePreviewStatus(file.id, { signal: controller.signal })
      .then((res) => {
        if (res && typeof res === "object" && res.available === false) {
          setStatus({ checked: true, available: false, reason: res.reason || "" });
        } else {
          setStatus({ checked: true, available: true, reason: "" });
        }
      })
      .catch(() => {
        setStatus({ checked: true, available: true, reason: "" });
      });
    return () => controller.abort();
  }, [file.id]);

  if (!status.checked) {
    return (
      <div className="flex flex-col items-center gap-2 text-sheet/70">
        <RefreshCw className="w-5 h-5 animate-spin" />
        <span className="text-xs">Checking document preview...</span>
      </div>
    );
  }

  if (status.available) {
    return (
      <Suspense fallback={<div className="text-sheet/70 text-xs">Loading converted PDF...</div>}>
        <PdfViewer file={file} convertedPreview />
      </Suspense>
    );
  }

  const downloadUrl = getDownloadUrl(file.id);
  return (
    <div className="bg-sheet border border-rule rounded-panel p-8 max-w-sm w-full text-center shadow-lg text-ink space-y-4">
      <div className="w-16 h-16 rounded-panel bg-fog border border-rule flex items-center justify-center mx-auto">
        <FileTypeIcon mimeType={file.mime_type} fileName={file.name} size={32} />
      </div>
      <div>
        <h3 className="text-base font-semibold truncate" title={file.name}>
          {file.name}
        </h3>
        <p className="text-xs text-slate mt-1">{file.mime_type || "Office document"}</p>
        <p className="text-xs text-slate tabular-nums mt-0.5">{formatBytes(file.size)}</p>
      </div>
      {status.reason && <p className="text-[11px] text-slate">{status.reason}</p>}
      <div className="flex flex-col gap-2">
        <a
          href={downloadUrl}
          download={file.name}
          className="inline-flex items-center justify-center gap-2 w-full py-2 px-4 bg-ink text-sheet text-xs font-semibold rounded-btn hover:opacity-90"
        >
          <Download className="w-4 h-4" />
          Download File
        </a>
        <a
          href={downloadUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center gap-2 w-full py-2 px-4 bg-fog border border-rule text-ink text-xs font-medium rounded-btn hover:bg-sheet"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          Open externally
        </a>
      </div>
    </div>
  );
}
