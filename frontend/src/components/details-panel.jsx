import React, { useState } from "react";
import { Link } from "react-router-dom";
import { X, Copy, Check, FileText, Folder as FolderIcon, HardDrive, ShieldCheck, MapPin } from "lucide-react";
import { preferencesStore } from "../lib/preferences";

export function DetailsPanel({ item, onClose, folderPathName = "Home", mediaInfo = null }) {
  const [copiedHash, setCopiedHash] = useState(false);
  const [reportedCategory, setReportedCategory] = useState(false);
  const [hideGps, setHideGps] = useState(() => Boolean(preferencesStore.get().hideGpsLocation));

  if (!item) return null;

  const isFolder = Boolean(item.isFolder || ("subfolders_count" in item && !("mime_type" in item)));
  const isFile = !isFolder;
  const file = isFile ? item : null;

  const copyHash = (hash) => {
    navigator.clipboard.writeText(hash);
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 2000);
  };

  const reportWrongCategory = () => {
    if (!file) return;
    const payload = {
      event: "report_wrong_category",
      file_id: file.id,
      name: file.name,
      mime_type: file.mime_type,
      category: file.category || "other",
      subtype: file.subtype || "other",
    };
    console.info("[TeleVault] Report wrong category:", JSON.stringify(payload));
    navigator.clipboard?.writeText(JSON.stringify(payload)).catch(() => {});
    setReportedCategory(true);
    setTimeout(() => setReportedCategory(false), 2500);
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

          {/* Badges for imported / compressed / missing */}
          <div className="flex flex-wrap items-center justify-center gap-1.5 mt-2">
            {file?.source === "imported" && (
              <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-fog border border-rule text-ink">
                Imported
              </span>
            )}
            {file?.is_compressed_photo && (
              <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
                Compressed by Telegram
              </span>
            )}
            {file?.is_missing && (
              <span className="px-2 py-0.5 text-[10px] font-medium rounded-full bg-fault/10 border border-fault/30 text-fault">
                Missing in Telegram
              </span>
            )}
          </div>
        </div>

        {/* Warning if missing in Telegram */}
        {(file?.is_missing || file?.is_lost) && (
          <div className="p-2.5 rounded bg-fault/10 border border-fault/20 text-fault text-xs space-y-1">
            <span className="font-semibold block">File missing in Telegram</span>
            <p>The underlying Telegram message is inaccessible.</p>
            <Link to="/settings/storage" className="underline font-medium inline-block">
              Inspect integrity status
            </Link>
          </div>
        )}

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

          {file?.updated_at && (
            <div>
              <span className="text-slate block text-[11px] mb-0.5">Modified on</span>
              <p className="font-medium text-ink tabular-nums">
                {new Date(file.updated_at).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </p>
            </div>
          )}

          {isFile && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="text-slate block text-[11px] mb-0.5">Source</span>
                <p className="font-medium text-ink capitalize">{file?.source || "uploaded"}</p>
              </div>
              <div>
                <span className="text-slate block text-[11px] mb-0.5">Share status</span>
                <p className="font-medium text-ink">{file?.is_shared ? "Shared via link" : "Private"}</p>
              </div>
            </div>
          )}

          {file?.description && (
            <div>
              <span className="text-slate block text-[11px] mb-0.5">Caption</span>
              <p className="text-ink text-xs bg-fog p-2 rounded border border-rule break-words whitespace-pre-wrap">
                {file.description}
              </p>
            </div>
          )}

          {isFile && (mediaInfo?.camera || file?.width || file?.duration_seconds) && (
            <div className="pt-2 border-t border-rule space-y-2">
              {file?.width && file?.height && (
                <div className="flex justify-between text-xs">
                  <span className="text-slate">Dimensions</span>
                  <span className="text-ink font-medium tabular-nums">
                    {file.width} × {file.height}
                  </span>
                </div>
              )}
              {mediaInfo?.camera && (
                <div className="flex justify-between text-xs">
                  <span className="text-slate">Camera</span>
                  <span className="text-ink font-medium text-right">{mediaInfo.camera}</span>
                </div>
              )}
              {mediaInfo?.lens && (
                <div className="flex justify-between text-xs">
                  <span className="text-slate">Lens</span>
                  <span className="text-ink font-medium text-right">{mediaInfo.lens}</span>
                </div>
              )}
              {(mediaInfo?.f_number || mediaInfo?.exposure_time || mediaInfo?.iso || mediaInfo?.focal_length) && (
                <div className="text-[11px] text-slate tabular-nums">
                  {[mediaInfo.focal_length, mediaInfo.f_number, mediaInfo.exposure_time, mediaInfo.iso ? `ISO ${mediaInfo.iso}` : null]
                    .filter(Boolean)
                    .join(" • ")}
                </div>
              )}
            </div>
          )}

          {isFile && mediaInfo?.gps_label && (
            <div className="pt-2 border-t border-rule space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5" />
                  Location
                </span>
                <label className="flex items-center gap-1 text-[11px] text-slate cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hideGps}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setHideGps(next);
                      preferencesStore.set({ hideGpsLocation: next });
                    }}
                  />
                  Hide location
                </label>
              </div>
              <p className="text-xs font-mono text-ink">
                {hideGps ? "Hidden for privacy" : mediaInfo.gps_label}
              </p>
            </div>
          )}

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
                  ? (file?.parts_count && file.parts_count > 1)
                    ? `Stored in ${file.parts_count} parts in Telegram`
                    : file?.size && file.size > 1.5 * 1024 * 1024 * 1024
                      ? "Stored in multiple 1.5 GB parts in Telegram"
                      : "Stored in 1 part in Telegram"
                  : "Metadata stored in SQLite"}
              </span>
            </div>

            <div className="flex items-center gap-2 text-slate text-xs">
              <ShieldCheck className="w-3.5 h-3.5 text-slate shrink-0" />
              <span>Original uncompressed quality</span>
            </div>

            {isFile && (
              <div className="pt-2 flex items-center justify-between gap-2 text-xs">
                <span className="text-slate">
                  Category:{" "}
                  <span className="font-medium text-ink capitalize">
                    {file?.category || "other"}
                  </span>
                  {file?.subtype && file.subtype !== file.category && file.subtype !== "other" && (
                    <span className="text-slate"> ({file.subtype})</span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={reportWrongCategory}
                  className="text-[11px] text-slate hover:text-ink underline"
                >
                  {reportedCategory ? "Logged" : "Report wrong category"}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}

