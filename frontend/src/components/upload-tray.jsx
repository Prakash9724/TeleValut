import React, { useState } from "react";
import { Link } from "react-router-dom";
import {
  ChevronDown,
  ChevronUp,
  X,
  Play,
  Pause,
  RotateCw,
  Clock,
  Folder,
  AlertCircle,
} from "lucide-react";
import { uploadManager } from "../lib/upload-manager";

export function UploadTray({
  uploads = [],
  onClearDone,
  isFullPage = false,
}) {
  const [isCollapsed, setIsCollapsed] = useState(false);

  if (uploads.length === 0 && !isFullPage) return null;

  const activeUploads = uploads.filter(
    (u) =>
      u.status === "uploading_server" ||
      u.status === "saving_telegram" ||
      u.status === "hashing" ||
      u.status === "queued" ||
      u.status === "flood_wait"
  );
  const activeCount = activeUploads.length;
  const isAllDone = uploads.length > 0 && activeCount === 0;

  const totalSpeed = activeUploads.reduce((acc, cur) => acc + (cur.speed || 0), 0);
  const totalBytesLeft = activeUploads.reduce(
    (acc, cur) => acc + Math.max(0, cur.size - cur.bytesUploaded),
    0
  );
  const aggregateRemainingSec =
    totalSpeed > 0 ? Math.round(totalBytesLeft / totalSpeed) : 0;

  const overallPercent =
    uploads.length > 0
      ? Math.round(
          uploads.reduce((acc, cur) => acc + cur.progress, 0) / uploads.length
        )
      : 0;

  const formatSize = (bytes) => {
    if (!bytes) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  const formatSpeed = (bytesPerSec) => {
    if (bytesPerSec === 0) return "0 KB/s";
    if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
    return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
  };

  const formatTime = (seconds) => {
    if (seconds <= 0) return "calculating...";
    if (seconds < 60) return `${seconds}s remaining`;
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}m ${secs}s remaining`;
  };

  const containerClasses = isFullPage
    ? "w-full max-w-4xl mx-auto p-4 md:p-6 text-ink"
    : "fixed bottom-5 right-5 z-40 w-96 max-w-[calc(100vw-2rem)] bg-sheet border border-rule rounded-panel shadow-xl overflow-hidden flex flex-col text-xs text-ink";

  return (
    <>
      <div id="tv-aria-live-announcer" aria-live="polite" className="sr-only" />

      <div className={containerClasses}>
        {/* Tray Header */}
        <div className="h-11 px-4 bg-fog/90 border-b border-rule flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-2.5 h-2.5 rounded-full bg-marigold animate-pulse" />
            <span className="font-semibold text-xs tracking-tight">
              {isAllDone
                ? "All uploads complete"
                : `Uploading ${activeCount} ${activeCount === 1 ? "file" : "files"}`}
            </span>
            {!isAllDone && totalSpeed > 0 && (
              <span className="text-[11px] text-slate tabular-nums">
                • {formatSpeed(totalSpeed)} • {formatTime(aggregateRemainingSec)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 text-slate">
            {!isFullPage && (
              <button
                type="button"
                onClick={() => setIsCollapsed(!isCollapsed)}
                className="p-1 hover:text-ink hover:bg-fog rounded transition-colors"
                title={isCollapsed ? "Expand uploads tray" : "Collapse uploads tray"}
              >
                {isCollapsed ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClearDone}
              className="p-1 hover:text-ink hover:bg-fog rounded transition-colors"
              title="Clear completed uploads"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Global Progress Bar */}
        {!isCollapsed && !isAllDone && (
          <div className="w-full h-1 bg-fog">
            <div
              className="h-full bg-marigold transition-all duration-300"
              style={{ width: `${overallPercent}%` }}
            />
          </div>
        )}

        {/* Body Items List */}
        {!isCollapsed && (
          <div className="max-h-80 overflow-y-auto divide-y divide-rule bg-sheet">
            {uploads.map((item) => (
              <div key={item.id} className="p-3.5 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-ink truncate select-all">
                      {item.name}
                    </p>
                    <p className="text-[11px] text-slate tabular-nums mt-0.5">
                      {formatSize(item.size)}
                      {item.speed > 0 && ` • ${formatSpeed(item.speed)}`}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0 text-slate">
                    {item.status === "uploading_server" && (
                      <button
                        type="button"
                        onClick={() => uploadManager.pause(item.id)}
                        className="p-1 hover:text-ink hover:bg-fog rounded"
                        title="Pause upload"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {item.status === "paused" && (
                      <button
                        type="button"
                        onClick={() => uploadManager.resume(item.id)}
                        className="p-1 hover:text-ink hover:bg-fog rounded"
                        title="Resume upload"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {item.status === "error" && (
                      <button
                        type="button"
                        onClick={() => uploadManager.retry(item.id)}
                        className="p-1 text-fault hover:bg-fault/10 rounded flex items-center gap-1 text-[11px]"
                        title="Retry upload"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>Retry</span>
                      </button>
                    )}

                    {item.status === "done" && item.folder_id && (
                      <Link
                        to={`/drive/${item.folder_id}`}
                        className="text-[11px] text-slate hover:text-ink underline flex items-center gap-1 mr-1"
                      >
                        <Folder className="w-3 h-3" />
                        <span>Show in folder</span>
                      </Link>
                    )}

                    <button
                      type="button"
                      onClick={() => uploadManager.cancel(item.id)}
                      className="p-1 hover:text-ink hover:bg-fog rounded"
                      title="Cancel and remove"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Two Labelled Stages */}
                <div className="grid grid-cols-2 gap-2 text-[10px]">
                  <div
                    className={`px-2 py-1 rounded border flex items-center justify-between ${
                      item.stage === "Sending to server" &&
                      item.status !== "done" &&
                      item.status !== "error"
                        ? "border-marigold/40 bg-marigold/10 text-ink font-medium"
                        : item.serverProgress === 100
                        ? "border-rule bg-fog text-slate line-through"
                        : "border-rule bg-fog/50 text-slate"
                    }`}
                  >
                    <span>1. Sending to server</span>
                    <span className="tabular-nums">
                      {item.serverProgress}%
                    </span>
                  </div>

                  <div
                    className={`px-2 py-1 rounded border flex items-center justify-between ${
                      item.stage === "Saving to Telegram" &&
                      item.status !== "done" &&
                      item.status !== "error"
                        ? "border-marigold/40 bg-marigold/10 text-ink font-medium"
                        : item.status === "done"
                        ? "border-rule bg-fog text-slate"
                        : "border-rule bg-fog/50 text-slate/60"
                    }`}
                  >
                    <span>2. Saving to Telegram</span>
                    <span className="tabular-nums">
                      {item.telegramProgress}%
                    </span>
                  </div>
                </div>

                {/* Segmented Part Tracker (> 1.5 GB) */}
                {item.totalParts > 1 && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-slate">
                      <span>Telegram parts (1.5 GB per chunk)</span>
                      <span className="tabular-nums font-medium text-ink">
                        Part {item.currentPart} of {item.totalParts}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 w-full">
                      {Array.from({ length: item.totalParts }).map((_, idx) => {
                        const partProg = item.partProgress?.[idx] || 0;
                        const isCurrent = item.currentPart === idx + 1;
                        return (
                          <div
                            key={idx}
                            className="flex-1 h-1.5 bg-fog rounded-full overflow-hidden border border-rule"
                            title={`Part ${idx + 1}: ${partProg}%`}
                          >
                            <div
                              className={`h-full transition-all duration-300 ${
                                isCurrent
                                  ? "bg-marigold"
                                  : partProg === 100
                                  ? "bg-ink"
                                  : "bg-slate/30"
                              }`}
                              style={{ width: `${partProg}%` }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* FloodWait Auto-Countdown */}
                {item.status === "flood_wait" && (
                  <div className="p-2 rounded bg-marigold/10 border border-marigold/30 text-ink text-[11px] flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5 text-marigold animate-spin" />
                    <span>
                      Telegram rate limit active. Resuming automatically in{" "}
                      <strong className="tabular-nums">{item.floodWaitCountdown}s</strong>...
                    </span>
                  </div>
                )}

                {/* Error Banner */}
                {item.status === "error" && (
                  <div className="p-2 rounded bg-fault/10 border border-fault/30 text-fault text-[11px] flex items-center gap-2">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{item.error || "Upload failed"}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

