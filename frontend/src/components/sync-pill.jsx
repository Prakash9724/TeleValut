import React, { useState, useEffect } from "react";
import { RefreshCw, Check, AlertCircle } from "lucide-react";
import { eventSourceStore } from "../lib/event-source";

export function SyncPill({ onClick }) {
  const [activeSync, setActiveSync] = useState(null);
  const [completedNotice, setCompletedNotice] = useState(null);

  useEffect(() => {
    // 1. Initial check for active jobs
    eventSourceStore.reconcile();

    // 2. Subscribe to sync events
    const unsubReconcile = eventSourceStore.subscribe("sync.reconcile", (jobs) => {
      if (Array.isArray(jobs) && jobs.length > 0) {
        const active = jobs.find(
          (j) => j.status === "running" || j.status === "counting" || j.status === "paused"
        );
        if (active) {
          setActiveSync(active);
        } else if (activeSync) {
          setActiveSync(null);
        }
      } else {
        setActiveSync(null);
      }
    });

    const unsubPhase = eventSourceStore.subscribe("sync.phase", (data) => {
      setActiveSync((prev) => ({
        ...(prev || {}),
        job_id: data.job_id,
        source_id: data.source_id,
        phase: data.phase,
        total: data.total || prev?.total || 0,
        status: "running",
      }));
    });

    const unsubCounts = eventSourceStore.subscribe("sync.counts", (data) => {
      setActiveSync((prev) => ({
        ...(prev || {}),
        job_id: data.job_id,
        source_id: data.source_id,
        phase: data.phase || "indexing",
        total: data.total || prev?.total || 0,
        indexed: data.indexed || 0,
        scanned: data.scanned || 0,
        skipped: data.skipped || 0,
        failed: data.failed || 0,
        speed: data.items_per_s || 0,
        status: "running",
      }));
    });

    const unsubDone = eventSourceStore.subscribe("sync.done", (data) => {
      setActiveSync(null);
      setCompletedNotice(`Synced ${data.indexed || 0} items`);
      setTimeout(() => setCompletedNotice(null), 5000);
    });

    const unsubFailed = eventSourceStore.subscribe("sync.failed", () => {
      setActiveSync(null);
    });

    return () => {
      unsubReconcile();
      unsubPhase();
      unsubCounts();
      unsubDone();
      unsubFailed();
    };
  }, []);

  if (completedNotice) {
    return (
      <div className="h-8 px-2.5 rounded-btn bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs flex items-center gap-1.5 font-medium animate-fade-in">
        <Check className="w-3.5 h-3.5" />
        <span>{completedNotice}</span>
      </div>
    );
  }

  if (!activeSync) return null;

  const isCounting = activeSync.phase === "counting";
  const indexed = activeSync.indexed || 0;
  const total = activeSync.total || 0;

  return (
    <button
      type="button"
      onClick={onClick}
      className="h-8 px-2.5 rounded-btn bg-fog border border-rule hover:border-ink/40 text-ink text-xs flex items-center gap-1.5 font-medium transition-colors cursor-pointer select-none"
      title="View sync progress details"
    >
      <RefreshCw className="w-3 h-3 text-marigold animate-spin" />
      <span className="tabular-nums font-mono">
        {isCounting
          ? "Counting channel..."
          : total > 0
          ? `Syncing ${indexed.toLocaleString()} / ${total.toLocaleString()}`
          : `Syncing ${indexed.toLocaleString()}`}
      </span>
    </button>
  );
}
