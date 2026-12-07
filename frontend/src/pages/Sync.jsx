import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  RefreshCw,
  Pause,
  Play,
  Settings as SettingsIcon,
  CheckCircle2,
  AlertTriangle,
  WifiOff,
  Clock,
  ChevronRight,
  ArrowLeft,
  Search,
  FolderOpen,
  Smartphone,
  Radio,
  Image as ImageIcon,
  Video,
  FileText,
  Music,
  File as FileIcon,
  RotateCcw,
  SkipForward,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { syncApi } from "../lib/api";
import { eventSourceStore } from "../lib/event-source";
import { formatBytes } from "../lib/formatters";
import { m, AnimatePresence, useMotionPreference } from "../lib/motion";

const SUMMARY_CACHE_KEY = "tv_sync_summary_cache";

const ERROR_GROUPS = [
  { key: "no_permission", label: "No permission", settingsPath: "/settings/devices" },
  { key: "file_too_large", label: "File too large", settingsPath: "/settings/devices" },
  { key: "telegram_wait", label: "Telegram wait", settingsPath: "/settings/import" },
  { key: "network", label: "Network", settingsPath: "/settings/import" },
  { key: "other", label: "Other", settingsPath: "/settings/import" },
];

const PHASES = [
  { key: "counting", label: "Counting" },
  { key: "indexing", label: "Indexing" },
  { key: "previews", label: "Previews" },
  { key: "done", label: "Done" },
];

function formatDuration(seconds) {
  if (seconds == null || seconds <= 0) return "< 1 min";
  const mins = Math.round(seconds / 60);
  if (mins < 1) return `${Math.round(seconds)} s`;
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}h ${rem}m`;
}

function formatRunDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday = d.toDateString() === yesterday.toDateString();
  const hhmm = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (isToday) return `Today ${hhmm}`;
  if (isYesterday) return `Yesterday ${hhmm}`;
  return `${d.toLocaleDateString()} ${hhmm}`;
}

function formatDayBucket(iso) {
  if (!iso) return "Unknown date";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Unknown date";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatRunHeadline(run) {
  const parts = [];
  if (run.photo_count > 0) parts.push(`${run.photo_count.toLocaleString()} photos`);
  if (run.video_count > 0) parts.push(`${run.video_count.toLocaleString()} videos`);
  if (run.document_count > 0) parts.push(`${run.document_count.toLocaleString()} docs`);
  if (run.audio_count > 0) parts.push(`${run.audio_count.toLocaleString()} audio`);
  const breakdownStr = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  const failedStr = run.failed_count > 0 ? `, ${run.failed_count.toLocaleString()} failed` : "";
  const sizeStr = run.bytes_total > 0 ? `, ${formatBytes(run.bytes_total)}` : "";
  const durStr = run.duration_seconds != null ? `, ${formatDuration(run.duration_seconds)}` : "";
  return `${formatRunDateTime(run.started_at)} - ${Number(run.synced_count || 0).toLocaleString()} files synced${breakdownStr}${failedStr}${sizeStr}${durStr}`;
}

function KindIcon({ kind }) {
  switch (kind) {
    case "photo":
      return <ImageIcon className="w-4 h-4 text-emerald-500 shrink-0" />;
    case "video":
      return <Video className="w-4 h-4 text-sky-500 shrink-0" />;
    case "document":
      return <FileText className="w-4 h-4 text-amber-500 shrink-0" />;
    case "audio":
      return <Music className="w-4 h-4 text-violet-500 shrink-0" />;
    default:
      return <FileIcon className="w-4 h-4 text-slate shrink-0" />;
  }
}

function RunDetailView({ runId }) {
  const navigate = useNavigate();
  const parentRef = useRef(null);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState("processed_at");
  const [order, setOrder] = useState("desc");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchInput.trim()), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const { data: runDetail, isLoading: detailLoading, isError: detailError, refetch: refetchDetail } = useQuery({
    queryKey: ["sync", "run-detail", runId],
    queryFn: ({ signal }) => syncApi.getRunDetail(runId, signal),
  });

  const {
    data: pagesData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: itemsLoading,
    isError: itemsError,
    refetch: refetchItems,
  } = useInfiniteQuery({
    queryKey: ["sync", "run-items", runId, statusFilter, kindFilter, debouncedQuery, sort, order],
    queryFn: ({ pageParam = null, signal }) =>
      syncApi.listRunItems(
        runId,
        { status: statusFilter, kind: kindFilter, q: debouncedQuery, sort, order, cursor: pageParam, limit: 50 },
        signal
      ),
    getNextPageParam: (lastPage) => (lastPage?.has_more ? lastPage.next_cursor : undefined),
    initialPageParam: null,
  });

  // Flatten items + inject sticky day header rows cleanly
  const flatRows = useMemo(() => {
    const rawItems = pagesData?.pages?.flatMap((p) => p?.items || []) || [];
    const rows = [];
    let lastDay = null;
    for (const item of rawItems) {
      const day = formatDayBucket(item.processed_at);
      if (day !== lastDay) {
        rows.push({ rowType: "header", key: `hdr:${day}:${rows.length}`, label: day });
        lastDay = day;
      }
      rows.push({ rowType: "item", key: item.id, item });
    }
    return rows;
  }, [pagesData]);

  const rowVirtualizer = useVirtualizer({
    count: hasNextPage ? flatRows.length + 1 : flatRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => (flatRows[index]?.rowType === "header" ? 32 : 56),
    overscan: 8,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  // Trigger cursor pagination when user scrolls near bottom
  useEffect(() => {
    const last = virtualItems[virtualItems.length - 1];
    if (!last) return;
    if (last.index >= flatRows.length - 5 && hasNextPage && !isFetchingNextPage) {
      fetchNextPage();
    }
  }, [virtualItems, flatRows.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-4">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => navigate("/sync")}
          className="px-3 h-9 rounded-btn border border-rule bg-sheet hover:bg-fog text-xs font-medium text-ink inline-flex items-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Sync</span>
        </button>
        <div className="min-w-0">
          <h1 className="text-base font-semibold text-ink truncate">
            {runDetail ? `${runDetail.source} — Run Details` : "Sync Run Details"}
          </h1>
          {runDetail && (
            <p className="text-xs text-slate truncate">{formatRunHeadline(runDetail)}</p>
          )}
        </div>
      </div>

      {detailLoading ? (
        <div className="h-24 rounded-xl bg-sheet border border-rule animate-pulse" />
      ) : detailError ? (
        <div className="p-4 rounded-xl bg-fault/5 border border-fault/30 flex items-center justify-between text-xs text-fault">
          <span>Could not load run summary.</span>
          <button type="button" onClick={() => refetchDetail()} className="px-3 py-1 rounded border border-fault/40 font-medium">
            Retry
          </button>
        </div>
      ) : runDetail && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 p-4 rounded-xl bg-sheet border border-rule text-xs">
          <div>
            <span className="text-[10px] text-slate uppercase block">Type</span>
            <span className="font-semibold text-ink capitalize">{runDetail.type}</span>
          </div>
          <div>
            <span className="text-[10px] text-slate uppercase block">Synced</span>
            <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
              {Number(runDetail.synced_count || 0).toLocaleString()}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate uppercase block">Failed</span>
            <span className="font-mono font-bold text-fault">{Number(runDetail.failed_count || 0).toLocaleString()}</span>
          </div>
          <div>
            <span className="text-[10px] text-slate uppercase block">Skipped</span>
            <span className="font-mono font-bold text-slate">{Number(runDetail.skipped_count || 0).toLocaleString()}</span>
          </div>
          <div>
            <span className="text-[10px] text-slate uppercase block">Volume</span>
            <span className="font-mono font-semibold text-ink">{formatBytes(runDetail.bytes_total || 0)}</span>
          </div>
        </div>
      )}

      {/* Search, Filter & Sort Controls */}
      <div className="p-3 rounded-xl bg-sheet border border-rule space-y-3">
        <div className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search files in this run..."
              aria-label="Search files in this run"
              className="w-full h-9 pl-8 pr-3 rounded-btn bg-fog border border-rule text-xs text-ink placeholder:text-slate focus:outline-none focus:border-ink"
            />
          </div>
          <select
            value={`${sort}:${order}`}
            onChange={(e) => {
              const [s, o] = e.target.value.split(":");
              setSort(s);
              setOrder(o);
            }}
            aria-label="Sort run items"
            className="h-9 px-3 rounded-btn bg-fog border border-rule text-xs text-ink"
          >
            <option value="processed_at:desc">Newest first</option>
            <option value="processed_at:asc">Oldest first</option>
            <option value="size:desc">Largest first</option>
            <option value="name:asc">Name A-Z</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-1.5 items-center text-[11px]">
          <span className="text-slate mr-1">Type:</span>
          {["all", "photo", "video", "document", "audio", "other"].map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKindFilter(k)}
              className={`px-2.5 h-7 rounded-full border capitalize transition-colors ${
                kindFilter === k ? "bg-ink text-sheet border-ink" : "bg-fog text-slate border-rule hover:text-ink"
              }`}
            >
              {k}
              {k !== "all" && runDetail?.kind_counts?.[k] ? ` (${runDetail.kind_counts[k].toLocaleString()})` : ""}
            </button>
          ))}
          <span className="text-slate ml-2 mr-1">Status:</span>
          {["all", "synced", "failed", "skipped"].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 h-7 rounded-full border capitalize transition-colors ${
                statusFilter === st ? "bg-ink text-sheet border-ink" : "bg-fog text-slate border-rule hover:text-ink"
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Virtualized Run Items List */}
      <div
        ref={parentRef}
        className="h-[520px] overflow-auto rounded-xl border border-rule bg-sheet"
        aria-label="Run file entries"
      >
        {itemsLoading ? (
          <div className="p-4 space-y-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-12 rounded bg-fog animate-pulse" />
            ))}
          </div>
        ) : itemsError ? (
          <div className="p-8 text-center text-xs text-fault space-y-2">
            <p>Failed to load run entries.</p>
            <button type="button" onClick={() => refetchItems()} className="px-3 py-1.5 border border-rule rounded-btn text-ink">
              Retry
            </button>
          </div>
        ) : flatRows.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate">
            No matching files in this run.
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualItems.map((vRow) => {
              if (vRow.index >= flatRows.length) {
                return (
                  <div
                    key="loader-row"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className="p-3 text-center text-xs text-slate"
                  >
                    Loading more entries...
                  </div>
                );
              }
              const entry = flatRows[vRow.index];
              if (entry.rowType === "header") {
                return (
                  <div
                    key={entry.key}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className="px-4 flex items-center bg-fog/95 border-b border-rule text-[11px] font-semibold text-slate sticky top-0 z-10"
                  >
                    {entry.label}
                  </div>
                );
              }
              const item = entry.item;
              const driveHref = item.folder_id ? `/drive/${item.folder_id}` : `/drive`;
              return (
                <div
                  key={entry.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${vRow.size}px`,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                  className="px-4 border-b border-rule/60 flex items-center justify-between gap-3 text-xs hover:bg-fog/40"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <KindIcon kind={item.kind} />
                    <div className="min-w-0">
                      <div className="font-medium text-ink truncate">{item.name}</div>
                      <div className="text-[11px] text-slate truncate">
                        {formatBytes(item.size)} • <span className="capitalize">{item.status}</span>
                        {item.error_message ? ` • ${item.error_message}` : ""}
                      </div>
                    </div>
                  </div>
                  {item.file_id && (
                    <Link
                      to={driveHref}
                      className="px-2.5 h-7 rounded-btn border border-rule bg-sheet hover:bg-fog text-[11px] font-medium text-ink inline-flex items-center gap-1 shrink-0"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>Show in Drive</span>
                    </Link>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default function SyncPage() {
  const { runId } = useParams();
  if (runId) {
    return (
      <AppShell>
        <RunDetailView runId={runId} />
      </AppShell>
    );
  }
  return (
    <AppShell>
      <SyncOverview />
    </AppShell>
  );
}

function SyncOverview() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { shouldReduceMotion } = useMotionPreference();
  const [activeTab, setActiveTab] = useState("in_progress"); // in_progress | attention | history
  const [errorGroupFilter, setErrorGroupFilter] = useState("");
  const [historyTypeFilter, setHistoryTypeFilter] = useState("");
  const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);
  const [cachedSummary, setCachedSummary] = useState(() => {
    try {
      const raw = localStorage.getItem(SUMMARY_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  // Throttled live SSE state (~4 updates/sec = 250ms)
  const [liveOverlay, setLiveOverlay] = useState(null);
  const [liveActiveItems, setLiveActiveItems] = useState([]);
  const [fadingIds, setFadingIds] = useState({});
  const pendingEventRef = useRef(null);
  const lastFlushRef = useRef(0);
  const flushTimerRef = useRef(null);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const {
    data: summaryData,
    isLoading: summaryLoading,
    isError: summaryError,
    refetch: refetchSummary,
  } = useQuery({
    queryKey: ["sync", "summary"],
    queryFn: ({ signal }) => syncApi.getSummary(signal),
    refetchInterval: 15000,
  });

  useEffect(() => {
    if (summaryData) {
      setCachedSummary(summaryData);
      try {
        localStorage.setItem(SUMMARY_CACHE_KEY, JSON.stringify(summaryData));
      } catch {
        // ignore storage quota errors
      }
    }
  }, [summaryData]);

  const { data: activeRes, refetch: refetchActive } = useQuery({
    queryKey: ["sync", "active"],
    queryFn: ({ signal }) => syncApi.getActive(signal),
    enabled: activeTab === "in_progress",
  });

  const {
    data: attentionPages,
    fetchNextPage: fetchMoreAttention,
    hasNextPage: hasMoreAttention,
    isLoading: attentionLoading,
    refetch: refetchAttention,
  } = useInfiniteQuery({
    queryKey: ["sync", "attention", errorGroupFilter],
    queryFn: ({ pageParam = null, signal }) =>
      syncApi.getAttention({ errorCode: errorGroupFilter || undefined, cursor: pageParam, limit: 50 }, signal),
    getNextPageParam: (lastPage) => (lastPage?.has_more ? lastPage.next_cursor : undefined),
    initialPageParam: null,
    enabled: activeTab === "attention",
  });

  const {
    data: runsPages,
    fetchNextPage: fetchMoreRuns,
    hasNextPage: hasMoreRuns,
    isLoading: runsLoading,
    refetch: refetchRuns,
  } = useInfiniteQuery({
    queryKey: ["sync", "runs", historyTypeFilter],
    queryFn: ({ pageParam = null, signal }) =>
      syncApi.listRuns({ type: historyTypeFilter || undefined, cursor: pageParam, limit: 30 }, signal),
    getNextPageParam: (lastPage) => (lastPage?.has_more ? lastPage.next_cursor : undefined),
    initialPageParam: null,
    enabled: activeTab === "history",
  });

  const flushBufferedSse = useCallback(() => {
    const evt = pendingEventRef.current;
    if (!evt) return;
    pendingEventRef.current = null;
    lastFlushRef.current = Date.now();

    if (evt.kind === "counts" || evt.kind === "phase") {
      const d = evt.data;
      setLiveOverlay((prev) => ({
        ...(prev || {}),
        run_id: d.run_id || d.job_id || prev?.run_id,
        type: d.sync_type || prev?.type || "import",
        source: d.source || prev?.source || "Channel Sync",
        status: d.status || "running",
        phase: d.phase || prev?.phase || "indexing",
        total_count: d.total ?? prev?.total_count ?? 0,
        synced_count: d.indexed ?? prev?.synced_count ?? 0,
        skipped_count: d.skipped ?? prev?.skipped_count ?? 0,
        failed_count: d.failed ?? prev?.failed_count ?? 0,
        remaining_count: d.remaining ?? Math.max(0, (d.total ?? 0) - (d.scanned ?? d.indexed ?? 0)),
        bytes_total: d.bytes_indexed ?? prev?.bytes_total ?? 0,
        items_per_s: d.items_per_s ?? prev?.items_per_s ?? 0,
        eta_seconds: d.eta_seconds ?? prev?.eta_seconds,
      }));
      if (Array.isArray(d.active_items)) {
        const nextList = d.active_items.slice(0, 20);
        setLiveActiveItems((prevItems) => {
          const nextIds = new Set(nextList.map((i) => i.id));
          const removed = prevItems.filter((i) => !nextIds.has(i.id)).map((i) => i.id);
          if (removed.length > 0 && !shouldReduceMotion) {
            setFadingIds((old) => {
              const copy = { ...old };
              removed.forEach((id) => {
                copy[id] = true;
              });
              return copy;
            });
            setTimeout(() => {
              setFadingIds((old) => {
                const copy = { ...old };
                removed.forEach((id) => delete copy[id]);
                return copy;
              });
            }, 1000);
          }
          return nextList;
        });
      }
    } else if (evt.kind === "done" || evt.kind === "failed") {
      setLiveOverlay(null);
      setLiveActiveItems([]);
      queryClient.invalidateQueries({ queryKey: ["sync"] });
    }
  }, [queryClient, shouldReduceMotion]);

  useEffect(() => {
    const queueFlush = (kind, data) => {
      pendingEventRef.current = { kind, data };
      if (kind === "done" || kind === "failed") {
        if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
        flushBufferedSse();
        return;
      }
      const now = Date.now();
      const elapsed = now - lastFlushRef.current;
      if (elapsed >= 250) {
        flushBufferedSse();
      } else if (!flushTimerRef.current) {
        flushTimerRef.current = setTimeout(() => {
          flushTimerRef.current = null;
          flushBufferedSse();
        }, 250 - elapsed);
      }
    };

    const u1 = eventSourceStore.subscribe("sync.phase", (d) => queueFlush("phase", d));
    const u2 = eventSourceStore.subscribe("sync.counts", (d) => queueFlush("counts", d));
    const u3 = eventSourceStore.subscribe("sync.done", (d) => queueFlush("done", d));
    const u4 = eventSourceStore.subscribe("sync.failed", (d) => queueFlush("failed", d));
    return () => {
      u1();
      u2();
      u3();
      u4();
      if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
    };
  }, [flushBufferedSse]);

  const effectiveSummary = summaryData || (!isOnline || summaryError ? cachedSummary : null);
  const activeRun = liveOverlay || effectiveSummary?.active_run || null;
  const attentionCount = effectiveSummary?.attention_count || 0;
  const state = activeRun
    ? activeRun.status === "paused"
      ? "paused"
      : "syncing"
    : effectiveSummary?.state || "up_to_date";

  const activeItemsToDisplay =
    liveActiveItems.length > 0 ? liveActiveItems.slice(0, 20) : (activeRes?.items || []).slice(0, 20);
  const attentionItems = attentionPages?.pages?.flatMap((p) => p?.items || []) || [];
  const attentionGroups = attentionPages?.pages?.[0]?.groups || effectiveSummary?.attention_by_error || {};
  const historyRuns = runsPages?.pages?.flatMap((p) => p?.runs || []) || [];

  const totalCount = activeRun?.total_count || 0;
  const syncedCount = activeRun?.synced_count || 0;
  const remainingCount = activeRun?.remaining_count ?? Math.max(0, totalCount - syncedCount);
  const failedCount = activeRun?.failed_count ?? attentionCount;
  const skippedCount = activeRun?.skipped_count ?? 0;
  const pct = totalCount > 0 ? Math.min(100, Math.round((syncedCount / totalCount) * 100)) : 0;

  const stateBadge = {
    syncing: { label: "Syncing", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30" },
    paused: { label: "Paused", cls: "bg-fog text-slate border-rule" },
    waiting: { label: effectiveSummary?.wait_reason || "Waiting", cls: "bg-fog text-slate border-rule" },
    needs_attention: { label: `Needs attention (${attentionCount})`, cls: "bg-fault/10 text-fault border-fault/30" },
    up_to_date: { label: "Up to date", cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30" },
  }[state] || { label: "Up to date", cls: "bg-fog text-slate border-rule" };

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-5">
      {!isOnline && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-ink flex items-center gap-2">
          <WifiOff className="w-4 h-4 text-amber-600" />
          <span>You are offline. Showing the last known sync summary.</span>
        </div>
      )}

      {/* 1. Always-visible Summary Header */}
      {summaryLoading && !effectiveSummary ? (
        <div className="h-44 rounded-xl bg-sheet border border-rule animate-pulse" aria-label="Loading sync summary" />
      ) : summaryError && !effectiveSummary ? (
        <div className="p-6 rounded-xl bg-sheet border border-fault/40 text-center space-y-3 text-xs">
          <p className="text-fault font-medium">Could not load sync status.</p>
          <button
            type="button"
            onClick={() => refetchSummary()}
            className="px-4 h-9 rounded-btn bg-ink text-sheet font-medium"
          >
            Retry
          </button>
        </div>
      ) : (
        <section aria-label="Sync summary" className="p-5 rounded-xl bg-sheet border border-rule space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-base font-semibold text-ink">Sync & Backup</h1>
                <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${stateBadge.cls}`}>
                  {stateBadge.label}
                </span>
                {attentionCount > 0 && state !== "needs_attention" && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("attention")}
                    className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-fault/10 text-fault border border-fault/30"
                  >
                    {attentionCount} need attention
                  </button>
                )}
              </div>
              <p className="text-xs text-slate flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  Last sync: {effectiveSummary?.last_sync_at ? formatRunDateTime(effectiveSummary.last_sync_at) : "Never"}
                </span>
                {effectiveSummary?.next_scheduled_at && (
                  <span>Next run: {formatRunDateTime(effectiveSummary.next_scheduled_at)}</span>
                )}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {activeRun?.status === "running" && (
                <button
                  type="button"
                  onClick={async () => {
                    await syncApi.pause({ jobId: activeRun.job_id, runId: activeRun.run_id });
                    refetchSummary();
                  }}
                  className="px-3 h-9 rounded-btn border border-rule bg-sheet hover:bg-fog text-xs font-medium text-ink inline-flex items-center gap-1.5"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>Pause</span>
                </button>
              )}
              {activeRun?.status === "paused" && (
                <button
                  type="button"
                  onClick={async () => {
                    await syncApi.resume({ jobId: activeRun.job_id, runId: activeRun.run_id });
                    refetchSummary();
                  }}
                  className="px-3 h-9 rounded-btn border border-rule bg-sheet hover:bg-fog text-xs font-medium text-ink inline-flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume</span>
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  await syncApi.start();
                  refetchSummary();
                  refetchActive();
                }}
                className="px-3.5 h-9 rounded-btn bg-ink text-sheet text-xs font-medium hover:opacity-90 inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${state === "syncing" ? "animate-spin" : ""}`} />
                <span>Sync now</span>
              </button>
              <button
                type="button"
                onClick={() => navigate("/settings/import")}
                className="px-3 h-9 rounded-btn border border-rule bg-sheet hover:bg-fog text-xs font-medium text-ink inline-flex items-center gap-1.5"
              >
                <SettingsIcon className="w-3.5 h-3.5" />
                <span>Settings</span>
              </button>
            </div>
          </div>

          {activeRun && (
            <div className="space-y-3 pt-2 border-t border-rule">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-ink">
                  {activeRun.source || "Active run"}: {syncedCount.toLocaleString()} of{" "}
                  {totalCount > 0 ? totalCount.toLocaleString() : "..."}
                </span>
                <span className="font-mono text-ink font-semibold tabular-nums">{pct}%</span>
              </div>

              <div className="w-full h-2 bg-fog rounded-full overflow-hidden border border-rule">
                <div className="h-full bg-ink transition-all duration-200" style={{ width: `${pct}%` }} />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate tabular-nums">
                <div className="flex flex-wrap gap-3">
                  <span>Remaining: {remainingCount.toLocaleString()}</span>
                  <span className="text-fault">Failed: {failedCount.toLocaleString()}</span>
                  <span>Skipped: {skippedCount.toLocaleString()}</span>
                </div>
                <div className="flex gap-3">
                  <span>{activeRun.items_per_s > 0 ? `${activeRun.items_per_s} items/s` : "calculating..."}</span>
                  {activeRun.eta_seconds > 0 && <span>ETA {formatDuration(activeRun.eta_seconds)}</span>}
                </div>
              </div>

              {activeRun.type === "import" && (
                <div className="flex items-center gap-2 pt-1">
                  {PHASES.map((p, idx) => {
                    const activeIdx = PHASES.findIndex((x) => x.key === (activeRun.phase || "counting"));
                    const done = idx < activeIdx || activeRun.phase === "done";
                    const cur = idx === activeIdx && activeRun.phase !== "done";
                    return (
                      <div key={p.key} className="flex items-center gap-1.5 text-[11px]">
                        <span
                          className={`px-2 py-0.5 rounded-full border ${
                            done
                              ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                              : cur
                              ? "bg-marigold/20 border-marigold text-ink font-semibold"
                              : "bg-fog border-rule text-slate"
                          }`}
                        >
                          {p.label}
                        </span>
                        {idx < PHASES.length - 1 && <span className="text-rule">/</span>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Coverage Strip: Both Channel Import Sync & Device Photo Backup */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-rule text-xs">
            <div className="p-3 rounded-lg bg-fog/50 border border-rule flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <Radio className="w-4 h-4 text-ink shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium text-ink truncate">
                    Channel Import Sync ({effectiveSummary?.sources?.length || 0} connected)
                  </div>
                  <div className="text-[11px] text-slate truncate">
                    {effectiveSummary?.sources?.length
                      ? effectiveSummary.sources.map((s) => s.title).join(", ")
                      : "No Telegram channels connected"}
                  </div>
                </div>
              </div>
              <Link to="/settings/import" className="text-[11px] font-medium text-ink hover:underline shrink-0">
                Configure
              </Link>
            </div>

            <div className="p-3 rounded-lg bg-fog/50 border border-rule flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <Smartphone className="w-4 h-4 text-ink shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium text-ink truncate">
                    Device Photo Backup ({effectiveSummary?.devices?.length || 0} device(s))
                  </div>
                  <div className="text-[11px] text-slate truncate">
                    {effectiveSummary?.devices?.length
                      ? effectiveSummary.devices
                          .map((d) => `${d.device_name} (${d.pending_sync_count} pending)`)
                          .join(", ")
                      : "No mobile device registered yet"}
                  </div>
                </div>
              </div>
              <Link to="/settings/devices" className="text-[11px] font-medium text-ink hover:underline shrink-0">
                Devices
              </Link>
            </div>
          </div>
        </section>
      )}

      {/* 2. Three Tabs (default = In progress) */}
      <div role="tablist" aria-label="Sync sections" className="flex items-center gap-2 border-b border-rule pb-2">
        {[
          { id: "in_progress", label: "In progress" },
          { id: "attention", label: `Needs attention (${attentionCount})` },
          { id: "history", label: "History" },
        ].map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={activeTab === t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-3.5 h-8 rounded-btn text-xs font-medium transition-colors ${
              activeTab === t.id
                ? "bg-ink text-sheet"
                : "bg-sheet text-slate border border-rule hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab 1: In Progress (active + <=10 queued, max ~20 rows) */}
      {activeTab === "in_progress" && (
        <section aria-label="In progress queue" className="rounded-xl bg-sheet border border-rule overflow-hidden">
          {activeItemsToDisplay.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto stroke-1.5" />
              <h2 className="text-sm font-semibold text-ink">Everything is up to date</h2>
              <p className="text-xs text-slate max-w-md mx-auto">
                Completed files move straight to History runs. Only active uploads and the next 10 queued items appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-rule">
              <AnimatePresence initial={false}>
                {activeItemsToDisplay.map((item) => (
                  <m.div
                    key={item.id}
                    initial={shouldReduceMotion ? false : { opacity: 0 }}
                    animate={{ opacity: fadingIds[item.id] ? 0 : 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: shouldReduceMotion ? 0 : 0.9 }}
                    className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <KindIcon kind={item.kind} />
                      <div className="min-w-0">
                        <div className="font-medium text-ink truncate">{item.name}</div>
                        <div className="text-[11px] text-slate">
                          {formatBytes(item.size)} • <span className="capitalize">{item.status}</span>
                        </div>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-fog border border-rule text-[10px] font-mono uppercase text-slate">
                      {item.status}
                    </span>
                  </m.div>
                ))}
              </AnimatePresence>
            </div>
          )}
        </section>
      )}

      {/* Tab 2: Needs Attention (grouped by error type + Retry / Skip / Open settings) */}
      {activeTab === "attention" && (
        <section aria-label="Needs attention items" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setErrorGroupFilter("")}
                className={`px-2.5 h-7 rounded-full border text-[11px] ${
                  errorGroupFilter === "" ? "bg-ink text-sheet border-ink" : "bg-sheet text-slate border-rule"
                }`}
              >
                All ({attentionCount})
              </button>
              {ERROR_GROUPS.map((g) => {
                const cnt = attentionGroups[g.key] || 0;
                if (cnt === 0 && errorGroupFilter !== g.key) return null;
                return (
                  <button
                    key={g.key}
                    type="button"
                    onClick={() => setErrorGroupFilter(g.key)}
                    className={`px-2.5 h-7 rounded-full border text-[11px] ${
                      errorGroupFilter === g.key ? "bg-ink text-sheet border-ink" : "bg-sheet text-slate border-rule"
                    }`}
                  >
                    {g.label} ({cnt})
                  </button>
                );
              })}
            </div>
            {attentionItems.length > 0 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await syncApi.retry({ allFailed: true });
                    refetchAttention();
                    refetchSummary();
                  }}
                  className="px-3 h-8 rounded-btn bg-ink text-sheet text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Retry all</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await syncApi.skipAttention({ allAttention: true });
                    refetchAttention();
                    refetchSummary();
                  }}
                  className="px-3 h-8 rounded-btn border border-rule bg-sheet text-xs font-medium text-ink"
                >
                  Skip all
                </button>
              </div>
            )}
          </div>

          <div className="rounded-xl bg-sheet border border-rule overflow-hidden">
            {attentionLoading ? (
              <div className="p-4 space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-12 rounded bg-fog animate-pulse" />
                ))}
              </div>
            ) : attentionItems.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto stroke-1.5" />
                <h2 className="text-sm font-semibold text-ink">Nothing needs attention</h2>
                <p className="text-xs text-slate">No failed or skipped files require manual action.</p>
              </div>
            ) : (
              <div className="divide-y divide-rule">
                {attentionItems.map((item) => {
                  const grp = ERROR_GROUPS.find((g) => g.key === item.error_code) || ERROR_GROUPS[4];
                  return (
                    <div key={item.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <div className="flex items-start gap-3 min-w-0">
                        <AlertTriangle className="w-4 h-4 text-fault shrink-0 mt-0.5" />
                        <div className="min-w-0">
                          <div className="font-medium text-ink truncate">{item.name}</div>
                          <div className="text-[11px] text-fault mt-0.5">
                            {grp.label}
                            {item.error_message ? `: ${item.error_message}` : ""}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await syncApi.retry({ itemIds: [item.id] });
                            refetchAttention();
                            refetchSummary();
                          }}
                          className="px-2.5 h-7 rounded-btn border border-rule bg-sheet hover:bg-fog text-ink font-medium inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Retry</span>
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await syncApi.skipAttention({ itemIds: [item.id] });
                            refetchAttention();
                            refetchSummary();
                          }}
                          className="px-2.5 h-7 rounded-btn border border-rule bg-sheet hover:bg-fog text-slate inline-flex items-center gap-1"
                        >
                          <SkipForward className="w-3 h-3" />
                          <span>Skip</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate(grp.settingsPath)}
                          className="px-2.5 h-7 rounded-btn border border-rule bg-fog text-ink"
                        >
                          Open settings
                        </button>
                      </div>
                    </div>
                  );
                })}
                {hasMoreAttention && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      onClick={() => fetchMoreAttention()}
                      className="px-4 h-8 rounded-btn border border-rule text-xs font-medium text-ink hover:bg-fog"
                    >
                      Load more
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Tab 3: History (compact run log, NOT individual files) */}
      {activeTab === "history" && (
        <section aria-label="Sync run history" className="space-y-3">
          <div className="flex items-center gap-1.5 text-[11px]">
            {[
              { id: "", label: "All runs" },
              { id: "import", label: "Channel imports" },
              { id: "device", label: "Device backups" },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setHistoryTypeFilter(f.id)}
                className={`px-3 h-7 rounded-full border ${
                  historyTypeFilter === f.id ? "bg-ink text-sheet border-ink" : "bg-sheet text-slate border-rule"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="rounded-xl bg-sheet border border-rule overflow-hidden">
            {runsLoading ? (
              <div className="p-4 space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-14 rounded bg-fog animate-pulse" />
                ))}
              </div>
            ) : historyRuns.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate">
                No past sync runs recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-rule">
                {historyRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => navigate(`/sync/runs/${run.id}`)}
                    className="w-full px-4 py-3.5 text-left hover:bg-fog/50 transition-colors flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                        {run.type === "device" ? (
                          <Smartphone className="w-3.5 h-3.5 text-slate shrink-0" />
                        ) : (
                          <Radio className="w-3.5 h-3.5 text-slate shrink-0" />
                        )}
                        <span className="truncate">{run.source}</span>
                        <span className="px-1.5 py-0.5 text-[10px] rounded bg-fog border border-rule text-slate capitalize">
                          {run.status}
                        </span>
                      </div>
                      <p className="text-xs text-slate truncate">{formatRunHeadline(run)}</p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate shrink-0" />
                  </button>
                ))}
                {hasMoreRuns && (
                  <div className="p-3 text-center">
                    <button
                      type="button"
                      onClick={() => fetchMoreRuns()}
                      className="px-4 h-8 rounded-btn border border-rule text-xs font-medium text-ink hover:bg-fog"
                    >
                      Load older runs
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
