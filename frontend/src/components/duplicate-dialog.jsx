import React from "react";
import { AlertCircle } from "lucide-react";

export function DuplicateDialog({
  isOpen,
  fileName,
  existingFile,
  onSkip,
  onKeepBoth,
}) {
  if (!isOpen) return null;

  const formatSize = (bytes) => {
    if (!bytes) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 backdrop-blur-xs animate-in fade-in duration-150">
      <div className="bg-sheet border border-rule rounded-panel max-w-sm w-full p-5 shadow-lg text-ink space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded bg-fog border border-rule text-ink shrink-0">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold tracking-tight">Already in your storage</h3>
            <p className="text-xs text-slate mt-1 leading-relaxed">
              A file with the same cryptographic SHA-256 fingerprint already exists in your vault.
            </p>
          </div>
        </div>

        <div className="p-3 bg-fog rounded border border-rule text-xs space-y-1">
          <p className="font-medium text-ink truncate">{fileName}</p>
          {existingFile && (
            <p className="text-slate text-[11px] tabular-nums">
              Size: {formatSize(existingFile.size)} • Uploaded:{" "}
              {new Date(existingFile.created_at).toLocaleDateString()}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-rule text-xs">
          <button
            type="button"
            onClick={onSkip}
            className="px-3 py-1.5 rounded-btn border border-rule bg-sheet text-ink hover:bg-fog font-medium transition-colors"
          >
            Skip
          </button>
          <button
            type="button"
            onClick={onKeepBoth}
            className="px-3 py-1.5 rounded-btn bg-ink text-sheet hover:opacity-90 font-medium transition-opacity"
          >
            Keep both
          </button>
        </div>
      </div>
    </div>
  );
}

