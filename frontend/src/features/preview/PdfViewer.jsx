import React, { useState } from "react";
import { FileText, Download } from "lucide-react";
import { authApi } from "../../lib/api";

export default function PdfViewer({ file }) {
  const [loadError, setLoadError] = useState(false);
  const token = authApi.getToken();
  const pdfUrl = `/api/files/${file.id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}#toolbar=1`;

  if (loadError) {
    return (
      <div className="bg-sheet rounded-panel p-6 max-w-sm text-center border border-rule shadow">
        <FileText className="w-10 h-10 text-slate mx-auto mb-2" />
        <h3 className="text-sm font-semibold text-ink mb-1">{file.name}</h3>
        <p className="text-xs text-slate mb-4">
          Browser PDF preview is blocked or not supported. Download the document to view it.
        </p>
        <a
          href={pdfUrl}
          download={file.name}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90"
        >
          <Download className="w-3.5 h-3.5" />
          Download PDF
        </a>
      </div>
    );
  }

  return (
    <div className="w-full h-full p-2 sm:p-4 flex flex-col">
      <iframe
        src={pdfUrl}
        title={file.name}
        onError={() => setLoadError(true)}
        className="w-full h-full rounded-panel border border-rule bg-sheet shadow-lg"
      />
    </div>
  );
}

