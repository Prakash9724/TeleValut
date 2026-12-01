import React, { useEffect, useState } from "react";
import { Activity, ChevronDown, ChevronUp, Clock, HardDrive, Zap, Gauge } from "lucide-react";
import { getWebVitals } from "../lib/vitals";

export function PerfOverlay() {
  const [isOpen, setIsOpen] = useState(false);
  const [metrics, setMetrics] = useState({
    folderOpen: null,
    thumbnails24: null,
    previewOpen: null,
    smThumbnail: null,
    uploadBrowserServer: null,
    uploadServerTg: null,
    serverTiming: null,
  });

  const [vitals, setVitals] = useState(() => getWebVitals());

  useEffect(() => {
    const handleMeasure = (e) => {
      const { name, duration } = e.detail;
      setMetrics((prev) => {
        const next = { ...prev };
        if (name === "folder-open") next.folderOpen = duration;
        if (name === "thumbnails-24-loaded") next.thumbnails24 = duration;
        if (name === "preview-first-pixels") next.previewOpen = duration;
        if (name === "sm-thumbnail-fetch") next.smThumbnail = duration;
        return next;
      });
    };

    const handleMetric = (e) => {
      const { name, value, unit } = e.detail;
      setMetrics((prev) => {
        const next = { ...prev };
        if (name === "upload-browser-server") next.uploadBrowserServer = `${value} ${unit}`;
        if (name === "upload-server-tg") next.uploadServerTg = `${value} ${unit}`;
        if (name === "server-timing") next.serverTiming = value;
        return next;
      });
    };

    const handleVital = (e) => {
      const { name, value, rating } = e.detail;
      setVitals((prev) => ({
        ...prev,
        [name]: { value, rating },
      }));
    };

    window.addEventListener("tv-perf-measure", handleMeasure);
    window.addEventListener("tv-perf-metric", handleMetric);
    window.addEventListener("tv-perf-vital", handleVital);

    return () => {
      window.removeEventListener("tv-perf-measure", handleMeasure);
      window.removeEventListener("tv-perf-metric", handleMetric);
      window.removeEventListener("tv-perf-vital", handleVital);
    };
  }, []);

  // Hide by default: only show if explicitly enabled via env or localStorage
  const isEnabled =
    import.meta.env.VITE_PERF_OVERLAY === "true" ||
    (typeof window !== "undefined" &&
      (localStorage.getItem("VITE_PERF_OVERLAY") === "true" ||
        window.__SHOW_PERF_OVERLAY__ === true));

  if (!isEnabled) {
    return null;
  }

  const getStatusBadge = (value, target, unit = "ms") => {
    if (value === null || value === undefined) return null;
    const num = typeof value === "object" ? value.value : value;
    const isGood = num <= target;
    const isWarning = num <= target * 1.5;
    return (
      <span
        className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-medium ${
          isGood
            ? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800"
            : isWarning
            ? "bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800"
            : "bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-400 dark:border-rose-800"
        }`}
      >
        {num} {unit} (&lt;{target})
      </span>
    );
  };

  return (
    <div className="fixed bottom-4 left-4 z-50 font-sans text-xs">
      <div className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border border-rule shadow-lg rounded-lg overflow-hidden w-84 text-ink">
        {/* Header */}
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className="w-full px-3 py-2 bg-fog hover:bg-sheet flex items-center justify-between transition-colors border-b border-rule cursor-pointer"
        >
          <div className="flex items-center gap-1.5 font-medium text-ink">
            <Activity className="w-3.5 h-3.5 text-slate" />
            <span>TeleVault Performance</span>
          </div>
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-slate" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5 text-slate" />
          )}
        </button>

        {/* Content */}
        {isOpen && (
          <div className="p-3 space-y-2.5 max-h-[80vh] overflow-y-auto">
            {/* Core Web Vitals */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate uppercase tracking-wider flex items-center gap-1">
                <Gauge className="w-3 h-3" /> Core Web Vitals
              </div>

              {/* INP */}
              <div className="flex items-center justify-between">
                <span className="text-slate">INP (Interaction to Next Paint)</span>
                <div>{getStatusBadge(vitals.INP?.value, 100) || <span className="text-slate/60 font-mono">--</span>}</div>
              </div>

              {/* LCP */}
              <div className="flex items-center justify-between">
                <span className="text-slate">LCP (Largest Contentful Paint)</span>
                <div>{getStatusBadge(vitals.LCP?.value, 1500) || <span className="text-slate/60 font-mono">--</span>}</div>
              </div>

              {/* CLS */}
              <div className="flex items-center justify-between">
                <span className="text-slate">CLS (Layout Shift)</span>
                <div>
                  {vitals.CLS?.value !== undefined && vitals.CLS?.value !== null ? (
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-medium ${
                        vitals.CLS.value <= 0.02
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400"
                          : "bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-400"
                      }`}
                    >
                      {vitals.CLS.value} (&lt;0.02)
                    </span>
                  ) : (
                    <span className="text-slate/60 font-mono">--</span>
                  )}
                </div>
              </div>
            </div>

            {/* Navigation & Renders */}
            <div className="pt-2 border-t border-rule/60 space-y-1.5">
              <div className="text-[11px] font-semibold text-slate uppercase tracking-wider flex items-center gap-1">
                <Clock className="w-3 h-3" /> App Timings
              </div>

              {/* Folder Open */}
              <div className="flex items-center justify-between">
                <span className="text-slate">Folder Open (Visited/Unvisited)</span>
                <div>{getStatusBadge(metrics.folderOpen, 100) || <span className="text-slate/60 font-mono">--</span>}</div>
              </div>

              {/* 24 Thumbnails */}
              <div className="flex items-center justify-between">
                <span className="text-slate">First 24 Thumbnails</span>
                <div>{getStatusBadge(metrics.thumbnails24, 500) || <span className="text-slate/60 font-mono">--</span>}</div>
              </div>

              {/* SM Thumbnail from disk */}
              <div className="flex items-center justify-between">
                <span className="text-slate">Thumbnail Disk Hit</span>
                <div>{getStatusBadge(metrics.smThumbnail, 50) || <span className="text-slate/60 font-mono">--</span>}</div>
              </div>

              {/* Preview First Pixels */}
              <div className="flex items-center justify-between">
                <span className="text-slate">Preview First Pixels</span>
                <div>{getStatusBadge(metrics.previewOpen, 300) || <span className="text-slate/60 font-mono">--</span>}</div>
              </div>
            </div>

            {/* Server-Timing Header */}
            {metrics.serverTiming && (
              <div className="pt-1.5 border-t border-rule/60">
                <div className="text-[10px] text-slate font-mono truncate" title={metrics.serverTiming}>
                  Server-Timing: {metrics.serverTiming}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
export default PerfOverlay;
