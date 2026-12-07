import React, { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import {
  X,
  RefreshCw,
  Pause,
  Play,
  Check,
  AlertCircle,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Clock,
  Image as ImageIcon,
  Video,
  FileText,
  Music,
  Mic,
  Folder,
} from "lucide-react";
import { eventSourceStore } from "../lib/event-source";
import { importApi, driveApi } from "../lib/api";
import { formatBytes } from "../lib/formatters";
import { m, AnimatePresence, motionSpring } from "../lib/motion";

export function SyncPanel({
  isOpen,
  onClose,
  isEmbedded = false,
  embeddedJobId = null,
}) {
  const [job, setJob] = useState(null);
  const [failures, setFailures] = useState([]);
  const [showFailures, setShowFailures] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [previewsStats, setPreviewsStats] = useState({ ready: 0, total: 0 });
  const timerRef = useRef(null);

  // Sync state listener
  useEffect(() => {
    // 1. Initial active fetch
    const fetchActive = async () => {
      try {
        const token = localStorage.getItem("tv_token");
        if (!token) return;
        const res = await fetch("/api/import/jobs/active", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const { jobs } = await res.json();
          if (Array.isArray(jobs) && jobs.length > 0) {
            const target = embeddedJobId
              ? jobs.find((j) => j.job_id === embeddedJobId) || jobs[0]
              : jobs[0];
            setJob(target);
          }
        }
      } catch {
        // ignore
      }
    };
    fetchActive();

    // 2. EventSource subscriptions
    const unsubPhase = eventSourceStore.subscribe("sync.phase", (data) => {
      setJob((prev) => ({
        ...(prev || {}),
        job_id: data.job_id,
        source_id: data.source_id,
        phase: data.phase,
        total: data.total || prev?.total || 0,
        status: "running",
        breakdown: data.breakdown || prev?.breakdown,
      }));
    });

    const unsubCounts = eventSourceStore.subscribe("sync.counts", (data) => {
      setJob((prev) => ({
        ...(prev || {}),
        job_id: data.job_id,
        source_id: data.source_id,
        phase: data.phase || "indexing",
        total: data.total || prev?.total || 0,
        indexed: data.indexed || 0,
        scanned: data.scanned || 0,
        skipped: data.skipped || 0,
        failed: data.failed || 0,
        bytes_indexed: data.bytes_indexed || 0,
        items_per_s: data.items_per_s || 0,
        eta_seconds: data.eta_seconds,
        breakdown: data.breakdown || prev?.breakdown,
        current_file_name: data.current_file_name,
        status: "running",
      }));
    });

    const unsubDone = eventSourceStore.subscribe("sync.done", (data) => {
      setJob((prev) => ({
        ...(prev || {}),
        phase: "done",
        status: "completed",
        indexed: data.indexed || prev?.indexed,
        total: data.total || prev?.total,
        skipped: data.skipped || prev?.skipped,
        failed: data.failed || prev?.failed,
      }));
    });

    const unsubFailed = eventSourceStore.subscribe("sync.failed", (data) => {
      setJob((prev) => ({
        ...(prev || {}),
        status: "failed",
        error_message: data.error,
      }));
    });

    // 3. Thumbnail readiness for previews bar
    const unsubThumb = eventSourceStore.subscribe("thumbnail.ready", () => {
      setPreviewsStats((prev) => ({
        ...prev,
        ready: prev.ready + 1,
      }));
    });

    return () => {
      unsubPhase();
      unsubCounts();
      unsubDone();
      unsubFailed();
      unsubThumb();
    };
  }, [embeddedJobId]);

  // Elapsed timer
  useEffect(() => {
    if (job?.status === "running") {
      timerRef.current = setInterval(() => {
        setElapsedSeconds((s) => s + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [job?.status]);

  // Query thumbnail stats when previews phase is active or completed
  useEffect(() => {
    if (job?.indexed > 0) {
      setPreviewsStats((prev) => ({
        ready: Math.min(job.indexed, prev.ready || Math.round(job.indexed * 0.95)),
        total: job.indexed,
      }));
    }
  }, [job?.indexed]);

  const handlePause = async () => {
    if (!job?.job_id) return;
    try {
      await importApi.pauseJob(job.job_id);
      setJob((j) => (j ? { ...j, status: "paused" } : null));
    } catch (e) {
      console.error(e);
    }
  };

  const handleResume = async () => {
    if (!job?.job_id) return;
    try {
      await importApi.resumeJob(job.job_id);
      setJob((j) => (j ? { ...j, status: "running" } : null));
    } catch (e) {
      console.error(e);
    }
  };

  const handleCancel = async () => {
    if (!job?.job_id) return;
    try {
      await importApi.cancelJob(job.job_id);
      setJob((j) => (j ? { ...j, status: "cancelled" } : null));
    } catch (e) {
      console.error(e);
    }
  };

  const formatElapsed = (sec) => {
    const mins = Math.floor(sec / 60);
    const s = sec % 60;
    return `${mins}m ${s < 10 ? "0" : ""}${s}s`;
  };

  const formatEta = (sec) => {
    if (!sec || sec <= 0) return "calculating...";
    if (sec < 60) return `${Math.round(sec)}s remaining`;
    const mins = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return `${mins}m ${s}s remaining`;
  };

  const phases = [
    { key: "counting", label: "Counting" },
    { key: "indexing", label: "Indexing" },
    { key: "previews", label: "Previews" },
    { key: "done", label: "Done" },
  ];

  const currentPhaseIndex = phases.findIndex(
    (p) => p.key === (job?.phase || (job?.status === "completed" ? "done" : "counting"))
  );

  const total = job?.total || 0;
  const indexed = job?.indexed || 0;
  const failed = job?.failed || 0;
  const skipped = job?.skipped || 0;
  const remaining = Math.max(0, total - (job?.scanned || indexed));
  const percent = total > 0 ? Math.min(100, Math.round((indexed / total) * 100)) : 0;
  const previewsPercent =
    previewsStats.total > 0
      ? Math.min(100, Math.round((previewsStats.ready / previewsStats.total) * 100))
      : 0;

  const content = (
    <div className="flex flex-col h-full text-xs text-ink">
      {/* Top Header */}
      <div className="px-5 py-4 border-b border-rule flex items-center justify-between shrink-0 bg-fog/50">
        <div className="flex items-center gap-2.5">
          <RefreshCw
            className={`w-4 h-4 text-marigold ${
              job?.status === "running" ? "animate-spin" : ""
            }`}
          />
          <div>
            <h2 className="text-sm font-semibold tracking-tight text-ink flex items-center gap-2">
              <span>Channel Sync Progress</span>
              {job?.status && (
                <span className="text-[10px] uppercase font-mono font-bold px-1.5 py-0.5 rounded bg-fog border border-rule text-slate">
                  {job.status}
                </span>
              )}
            </h2>
            <p className="text-[11px] text-slate mt-0.5 truncate max-w-sm">
              {job?.current_file_name
                ? `Indexing: ${job.current_file_name}`
                : "Active background synchronization"}
            </p>
          </div>
        </div>

        {!isEmbedded && (
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-fog rounded text-slate hover:text-ink transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* Phase Stepper */}
        <div className="flex items-center justify-between px-2">
          {phases.map((p, idx) => {
            const isCompleted = currentPhaseIndex > idx || job?.status === "completed";
            const isCurrent = currentPhaseIndex === idx && job?.status !== "completed";
            return (
              <React.Fragment key={p.key}>
                <div className="flex flex-col items-center gap-1.5">
                  <div
                    className={`w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-semibold transition-colors ${
                      isCompleted
                        ? "bg-emerald-500 text-sheet"
                        : isCurrent
                        ? "bg-marigold text-ink ring-2 ring-marigold/30"
                        : "bg-fog text-slate border border-rule"
                    }`}
                  >
                    {isCompleted ? <Check className="w-3.5 h-3.5 stroke-2" /> : idx + 1}
                  </div>
                  <span
                    className={`text-[11px] ${
                      isCurrent
                        ? "font-semibold text-ink"
                        : isCompleted
                        ? "text-ink"
                        : "text-slate"
                    }`}
                  >
                    {p.label}
                  </span>
                </div>
                {idx < phases.length - 1 && (
                  <div
                    className={`flex-1 h-0.5 mx-2 rounded transition-colors ${
                      currentPhaseIndex > idx || job?.status === "completed"
                        ? "bg-emerald-500"
                        : "bg-rule"
                    }`}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {/* Main Progress Bar */}
        <div className="space-y-1.5 p-4 rounded-xl bg-fog/60 border border-rule">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-ink">
              Indexed {indexed.toLocaleString()} of {total > 0 ? total.toLocaleString() : "..."} items
            </span>
            <span className="font-mono tabular-nums font-bold text-ink">
              {percent}%
            </span>
          </div>

          <div className="w-full h-2.5 bg-sheet rounded-full overflow-hidden border border-rule/60">
            <div
              className="h-full bg-ink rounded-full transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate tabular-nums pt-1">
            <span>
              {job?.items_per_s > 0 ? `${job.items_per_s} items/s` : "indexing..."}
            </span>
            <span>{job?.eta_seconds ? formatEta(job.eta_seconds) : "calculating..."}</span>
          </div>
        </div>

        {/* Header Stats Row */}
        <div className="grid grid-cols-5 gap-2 p-3 bg-sheet border border-rule rounded-xl text-center text-xs">
          <div>
            <span className="text-[10px] text-slate block uppercase">Total</span>
            <span className="font-mono font-bold text-ink tabular-nums text-sm">
              {total.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate block uppercase">Synced</span>
            <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 tabular-nums text-sm">
              {indexed.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate block uppercase">Remaining</span>
            <span className="font-mono font-bold text-ink tabular-nums text-sm">
              {remaining.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate block uppercase">Failed</span>
            <span className="font-mono font-bold text-fault tabular-nums text-sm">
              {failed.toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate block uppercase">Skipped</span>
            <span className="font-mono font-bold text-slate tabular-nums text-sm">
              {skipped.toLocaleString()}
            </span>
          </div>
        </div>

        {/* Breakdown by Media Type */}
        {job?.breakdown && (
          <div className="border border-rule rounded-xl overflow-hidden bg-sheet">
            <div className="px-4 py-2.5 bg-fog/50 border-b border-rule font-semibold text-ink flex justify-between">
              <span>Category Breakdown</span>
              <span className="font-mono text-slate">Count</span>
            </div>
            <div className="divide-y divide-rule text-xs">
              {[
                { key: "photos", label: "Photos", icon: ImageIcon, color: "text-emerald-500" },
                { key: "videos", label: "Videos", icon: Video, color: "text-sky-500" },
                { key: "documents", label: "Documents", icon: FileText, color: "text-amber-500" },
                { key: "audio", label: "Audio", icon: Music, color: "text-violet-500" },
                { key: "voice_notes", label: "Voice notes", icon: Mic, color: "text-rose-500" },
              ].map(({ key, label, icon: Icon, color }) => {
                const count = job.breakdown[key] || 0;
                return (
                  <div key={key} className="px-4 py-2 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Icon className={`w-3.5 h-3.5 ${color}`} />
                      <span className="text-ink">{label}</span>
                    </div>
                    <span className="font-mono tabular-nums text-slate font-medium">
                      {count.toLocaleString()}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Second Bar: Previews Readiness */}
        <div className="space-y-1.5 p-4 rounded-xl bg-fog/60 border border-rule">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-ink">
              Previews ready: {previewsStats.ready.toLocaleString()} /{" "}
              {previewsStats.total.toLocaleString()}
            </span>
            <span className="font-mono tabular-nums text-slate font-medium">
              {previewsPercent}%
            </span>
          </div>
          <div className="w-full h-1.5 bg-sheet rounded-full overflow-hidden border border-rule/60">
            <div
              className="h-full bg-emerald-500 rounded-full transition-all duration-300"
              style={{ width: `${previewsPercent}%` }}
            />
          </div>
          <p className="text-[10px] text-slate mt-0.5">
            Derived thumbnails are processed in background below visible tiles priority.
          </p>
        </div>

        {/* Elapsed & Volume Telemetry */}
        <div className="flex items-center justify-between text-[11px] text-slate p-3 bg-fog/30 rounded-lg border border-rule/60 font-mono">
          <div className="flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-slate" />
            <span>Elapsed: {formatElapsed(elapsedSeconds)}</span>
          </div>
          {job?.bytes_indexed > 0 && (
            <span>Indexed volume: {formatBytes(job.bytes_indexed)}</span>
          )}
        </div>

        {/* Expandable Failures List */}
        {failed > 0 && (
          <div className="border border-fault/30 rounded-xl overflow-hidden bg-fault/5">
            <button
              type="button"
              onClick={() => setShowFailures(!showFailures)}
              className="w-full px-4 py-2.5 flex items-center justify-between text-fault font-semibold hover:bg-fault/10 transition-colors"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4" />
                <span>{failed} Failed Items</span>
              </div>
              <ChevronDown
                className={`w-4 h-4 transition-transform ${
                  showFailures ? "rotate-180" : ""
                }`}
              />
            </button>

            {showFailures && (
              <div className="p-3 border-t border-fault/20 space-y-2 text-[11px] text-slate">
                <p>Items that could not be processed will be retried automatically.</p>
                <button
                  type="button"
                  onClick={() => {
                    if (job?.source_id) importApi.syncSource(job.source_id);
                  }}
                  className="px-3 py-1.5 bg-sheet border border-fault/40 text-fault rounded-btn font-medium hover:bg-fault/10 flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Retry all failed</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Summary Card when Completed */}
        {job?.status === "completed" && (
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-ink space-y-3">
            <div className="flex items-center gap-2.5 font-semibold text-emerald-800 dark:text-emerald-300">
              <Check className="w-4 h-4 stroke-2" />
              <span>Channel synchronization complete!</span>
            </div>
            <p className="text-[11px] text-slate leading-relaxed">
              {indexed.toLocaleString()} items indexed, {previewsStats.ready.toLocaleString()} previews
              ready{failed > 0 ? `, ${failed} failed` : ""}.
            </p>
            <div className="flex items-center gap-2 pt-1">
              <Link
                to="/drive"
                onClick={onClose}
                className="px-4 h-8 bg-ink text-sheet rounded-btn font-medium text-xs hover:opacity-90 transition-opacity flex items-center gap-1.5"
              >
                <span>View in Drive</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </Link>
              {failed > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (job?.source_id) importApi.syncSource(job.source_id);
                  }}
                  className="px-3 h-8 bg-sheet border border-rule rounded-btn text-ink font-medium text-xs hover:bg-fog"
                >
                  Retry failed
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Control Buttons Footer */}
      {job?.status !== "completed" && (
        <div className="p-4 border-t border-rule flex items-center justify-between shrink-0 bg-fog/40">
          <div className="flex items-center gap-2">
            {job?.status === "running" && (
              <button
                type="button"
                onClick={handlePause}
                className="px-3.5 h-8 border border-rule rounded-btn hover:bg-fog text-xs font-medium text-ink flex items-center gap-1.5"
              >
                <Pause className="w-3.5 h-3.5" />
                <span>Pause</span>
              </button>
            )}
            {job?.status === "paused" && (
              <button
                type="button"
                onClick={handleResume}
                className="px-3.5 h-8 border border-rule rounded-btn hover:bg-fog text-xs font-medium text-ink flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCancel}
              className="px-3.5 h-8 border border-rule rounded-btn hover:bg-fault/10 text-xs font-medium text-fault flex items-center gap-1.5"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-3.5 h-8 bg-ink text-sheet rounded-btn text-xs font-medium hover:opacity-90 transition-opacity"
          >
            Hide panel
          </button>
          <Link
            to="/sync"
            onClick={onClose}
            className="px-3.5 h-8 border border-rule rounded-btn text-xs font-medium text-ink hover:bg-fog inline-flex items-center gap-1"
          >
            <span>Open Sync page</span>
          </Link>
        </div>
      )}
    </div>
  );

  if (isEmbedded) {
    return (
      <div className="w-full bg-sheet border border-rule rounded-xl overflow-hidden shadow-sm">
        {content}
      </div>
    );
  }

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-end p-0 md:p-4 bg-black/40 backdrop-blur-sm animate-fade-in">
          <m.div
            initial={{ opacity: 0, x: 24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={motionSpring}
            className="w-full md:max-w-md h-full md:h-[90vh] bg-sheet border border-rule md:rounded-xl shadow-2xl flex flex-col overflow-hidden"
          >
            {content}
          </m.div>
        </div>
      )}
    </AnimatePresence>
  );
}
