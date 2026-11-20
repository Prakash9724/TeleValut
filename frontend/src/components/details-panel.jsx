import React, { useState } from "react";
import { X, Copy, Check, FileText, Folder as FolderIcon, HardDrive, ShieldCheck } from "lucide-react";

export function DetailsPanel({ item, onClose, folderPathName = "Home" }) {
  const [copiedHash, setCopiedHash] = useState(false);

  if (!item) return null;

  const isFolder = Boolean(item.isFolder || ("subfolders_count" in item && !("mime_type" in item)));
  const isFile = !isFolder;
  const file = isFile ? item : null;

  const copyHash = (hash) => {
    navigator.clipboard.writeText(hash);
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 2000);
  };

  const formatSize = (bytes) => {
    if (!bytes || bytes === 0) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  return (
    <aside className="w-80 bg-sheet border-l border-rule h-full flex flex-col shrink-0 z-20 overflow-y-auto">
      {/* Header */}
      <div className="h-11 px-4 border-b border-rule flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">Details</span>
        <button
          type="button"
          onClick={onClose}
          className="text-slate hover:text-ink p-1 rounded hover:bg-fog transition-colors"
          title="Close details"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 space-y-6">
        {/* Preview box */}
        <div className="w-full aspect-[4/3] rounded-panel border border-rule bg-fog/60 flex flex-col items-center justify-center p-4 text-center relative overflow-hidden">
          {isFolder ? (
            <FolderIcon className="w-12 h-12 text-slate stroke-1" />
          ) : (
            <FileText className="w-12 h-12 text-slate stroke-1" />
          )}
          <span className="mt-2 text-xs font-medium text-ink truncate max-w-[200px]">
            {item.name}
          </span>
          <span className="text-[10px] text-slate uppercase tracking-wider">
            {isFolder ? "Folder" : file?.mime_type || "File"}
          </span>
        </div>

        {/* Info properties list */}
        <div className="space-y-3.5 text-xs">
          <div>
            <span className="text-slate block text-[11px] mb-0.5">Name</span>
            <p className="font-medium text-ink break-all select-all">{item.name}</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <span className="text-slate block text-[11px] mb-0.5">Size</span>
              <p className="font-medium text-ink tabular-nums">
                {isFolder ? "Calculated on demand" : formatSize(file?.size)}
              </p>
            </div>
            <div>
              <span className="text-slate block text-[11px] mb-0.5">Location</span>
              <p className="font-medium text-ink truncate">{folderPathName}</p>
            </div>
          </div>

          <div>
            <span className="text-slate block text-[11px] mb-0.5">Uploaded on</span>
            <p className="font-medium text-ink tabular-nums">
              {new Date(item.created_at).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </p>
          </div>

          {isFile && file?.sha256 && (
            <div>
              <div className="flex items-center justify-between mb-0.5">
                <span className="text-slate text-[11px]">SHA-256 checksum</span>
                <button
                  type="button"
                  onClick={() => file.sha256 && copyHash(file.sha256)}
                  className="text-[10px] text-slate hover:text-ink flex items-center gap-1"
                >
                  {copiedHash ? <Check className="w-3 h-3 text-ink" /> : <Copy className="w-3 h-3" />}
                  {copiedHash ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="font-mono text-[11px] text-slate/90 break-all p-1.5 rounded bg-fog border border-rule select-all">
                {file.sha256}
              </p>
            </div>
          )}

          {/* Storage Chunk Indicator */}
          <div className="pt-2 border-t border-rule space-y-2">
            <div className="flex items-center gap-2 text-slate text-xs">
              <HardDrive className="w-3.5 h-3.5 text-slate shrink-0" />
              <span>
                {isFile
                  ? file?.size && file.size > 1.5 * 1024 * 1024 * 1024
                    ? "Stored in 1.5 GB parts in Telegram"
                    : "Stored as 1 document in Telegram"
                  : "Metadata stored in SQLite"}
              </span>
            </div>

            <div className="flex items-center gap-2 text-slate text-xs">
              <ShieldCheck className="w-3.5 h-3.5 text-slate shrink-0" />
              <span>Original uncompressed quality</span>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}

