import React, { useCallback, useEffect, useMemo, useRef, useState, Suspense, lazy } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  FileText,
  Search as SearchIcon,
  SlidersHorizontal,
  ArrowUp,
  ArrowDown,
  LayoutList,
  LayoutGrid,
  Star,
  Share2,
  MoreVertical,
  Check,
  AlertCircle,
  RefreshCw,
  WifiOff,
  X,
  Folder,
  Layers,
  Upload,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { SelectionBar } from "../components/selection-bar";
import { ContextMenu } from "../components/context-menu";
import { DetailsPanel } from "../components/details-panel";
import { MoveDialog } from "../components/move-dialog";
import { ShareDialog } from "../components/share-dialog";
import { UndoToast } from "../components/undo-toast";
import { OptimizedImage } from "../components/optimized-image";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { driveApi, favoritesApi, getDownloadUrl, shareApi } from "../lib/api";
import { queryClient } from "../lib/query-client";
import { preferencesStore } from "../lib/preferences";
import { eventSourceStore } from "../lib/event-source";
import { selectionStore, useIsItemSelected, useSelectedIds } from "../lib/selection-store";
import { formatBytes, formatDateWithPref } from "../lib/formatters";
import { UploadTray } from "../components/upload-tray";
import { uploadManager } from "../lib/upload-manager";

const PreviewOverlay = lazy(() =>
  import("../features/preview/PreviewOverlay").then((m) => ({ default: m.PreviewOverlay }))
);

const SUBTYPE_CHIPS = [
  { key: "all", label: "All" },
  { key: "pdf", label: "PDF" },
  { key: "word", label: "Word" },
  { key: "excel", label: "Excel" },
  { key: "powerpoint", label: "PowerPoint" },
  { key: "text_code", label: "Text and code" },
  { key: "ebook", label: "Ebooks" },
  { key: "archive", label: "Archives" },
  { key: "audio", label: "Audio" },
  { key: "other", label: "Other" },
];

const SUBTYPE_LABELS = {
  pdf: "PDF",
  word: "Word",
  excel: "Excel",
  powerpoint: "PowerPoint",
  text: "Text",
  code: "Code",
  ebook: "Ebook",
  archive: "Archive",
  apk: "APK",
  audio: "Audio",
  voice_note: "Voice note",
  other: "Other",
};

function middleTruncate(text = "", maxLen = 44) {
  if (!text || text.length <= maxLen) return text;
  const keep = Math.floor((maxLen - 3) / 2);
  return `${text.slice(0, keep)}...${text.slice(text.length - keep)}`;
}

function getTypeDisplayLabel(item) {
  const sub = (item.subtype || "").toLowerCase();
  if (SUBTYPE_LABELS[sub]) return SUBTYPE_LABELS[sub];
  const cat = (item.category || "").toLowerCase();
  if (SUBTYPE_LABELS[cat]) return SUBTYPE_LABELS[cat];
  return "Document";
}

function getMonthGroupKey(dateStr) {
  if (!dateStr) return "Unknown date";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return "Unknown date";
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function DocumentSkeletonRows() {
  return (
    <div className="divide-y divide-rule animate-pulse select-none" role="status" aria-label="Loading documents">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 sm:px-6 h-12">
          <div className="w-4 h-4 rounded-full bg-rule/50 shrink-0" />
          <div className="w-8 h-8 rounded bg-rule/50 shrink-0" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3.5 bg-rule/50 rounded" style={{ width: `${30 + ((i * 23) % 45)}%` }} />
            <div className="h-2.5 w-32 bg-rule/40 rounded" />
          </div>
          <div className="h-3 w-14 bg-rule/40 rounded hidden sm:block" />
        </div>
      ))}
    </div>
  );
}

export default function Documents() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialPrefs = useMemo(() => preferencesStore.get(), []);

  // Active subtype filter & search
  const [activeSubtype, setActiveSubtype] = useState("all");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  // Sort, View & Group preferences
  const [sortBy, setSortBy] = useState(initialPrefs.documentsSort || "modified");
  const [sortOrder, setSortOrder] = useState(initialPrefs.documentsOrder || "desc");
  const [viewMode, setViewMode] = useState(initialPrefs.documentsView || "list");
  const [groupBy, setGroupBy] = useState(initialPrefs.documentsGroupBy || "none");

  // Advanced Filters Drawer
  const [showFilters, setShowFilters] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [minSize, setMinSize] = useState("");
  const [maxSize, setMaxSize] = useState("");
  const [folderId, setFolderId] = useState("all");
  const [favouritesOnly, setFavouritesOnly] = useState(false);

  // Offline status
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false
  );

  // Selection, Menus, Modals & Inline Rename
  const selectedIds = useSelectedIds();
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const [contextMenu, setContextMenu] = useState(null);
  const [detailsItem, setDetailsItem] = useState(null);
  const [shareItem, setShareItem] = useState(null);
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [moveTargetItems, setMoveTargetItems] = useState([]);
  const [renamingId, setRenamingId] = useState(null);
  const [renameValue, setRenameValue] = useState("");
  const [undoToast, setUndoToast] = useState(null);
  const [isUploadTrayOpen, setIsUploadTrayOpen] = useState(false);
  const [activeUploadsCount, setActiveUploadsCount] = useState(0);
  const uploadInputRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(searchInput.trim()), 200);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    const unsub = uploadManager.subscribe((state) => {
      setActiveUploadsCount(state.activeCount || 0);
    });
    return unsub;
  }, []);

  const updatePref = (updates) => {
    preferencesStore.set(updates);
  };

  // Load folder options for Filter sheet
  const { data: foldersList = [] } = useQuery({
    queryKey: ["documents", "folders-filter"],
    queryFn: () => driveApi.getFolders(null).catch(() => []),
    staleTime: 60 * 1000,
  });

  const queryFilters = useMemo(
    () => ({
      subtype: activeSubtype,
      q: debouncedQuery,
      sort: sortBy,
      order: sortOrder,
      minSize,
      maxSize,
      from: dateFrom,
      to: dateTo,
      folderId,
      favourites: favouritesOnly,
    }),
    [activeSubtype, debouncedQuery, sortBy, sortOrder, minSize, maxSize, dateFrom, dateTo, folderId, favouritesOnly]
  );

  // Main infinite paginated query — filter & sort keys isolate caches completely
  const {
    data,
    isLoading,
    isError,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    refetch,
  } = useInfiniteQuery({
    queryKey: ["documents", queryFilters],
    queryFn: ({ pageParam, signal }) =>
      driveApi.getDocuments({
        ...queryFilters,
        cursor: pageParam || undefined,
        limit: 60,
        signal,
      }),
    initialPageParam: null,
    getNextPageParam: (lastPage) => (lastPage?.has_more ? lastPage.next_cursor : undefined),
    staleTime: 25 * 1000,
  });

  // Dedicated counts query (fallback & background sync)
  const { data: countsRes } = useQuery({
    queryKey: ["documents", "counts", folderId],
    queryFn: ({ signal }) => driveApi.getDocumentCounts(folderId, { signal }),
    staleTime: 25 * 1000,
  });

  const documents = useMemo(
    () => (data?.pages || []).flatMap((p) => p.files || []),
    [data]
  );

  const subtypeCounts = useMemo(
    () => data?.pages?.[0]?.subtype_counts || countsRes?.counts || {},
    [data, countsRes]
  );

  // Prefetch next page on idle when a cursor exists
  useEffect(() => {
    const lastPage = data?.pages?.[data.pages.length - 1];
    if (!lastPage?.has_more || !lastPage?.next_cursor || isOffline) return;
    const timer = setTimeout(() => {
      queryClient.prefetchQuery({
        queryKey: ["documents", "prefetch-next", queryFilters, lastPage.next_cursor],
        queryFn: ({ signal }) =>
          driveApi.getDocuments({
            ...queryFilters,
            cursor: lastPage.next_cursor,
            limit: 60,
            signal,
          }),
        staleTime: 20 * 1000,
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [data, queryFilters, isOffline]);

  // Live SSE refresh on upload / thumbnail ready / storage mutation
  useEffect(() => {
    const refreshDocs = () => {
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    };
    window.addEventListener("tv:file-uploaded", refreshDocs);
    const unsubStorage = eventSourceStore.subscribe("storage.changed", refreshDocs);
    const unsubThumb = eventSourceStore.subscribe("thumbnail.ready", refreshDocs);
    return () => {
      window.removeEventListener("tv:file-uploaded", refreshDocs);
      unsubStorage();
      unsubThumb();
    };
  }, []);

  // Build grouped or flat list rows for virtualization
  const virtualRows = useMemo(() => {
    if (groupBy === "none") {
      return documents.map((doc, idx) => ({ type: "item", item: doc, idx }));
    }
    const buckets = new Map();
    documents.forEach((doc) => {
      const key =
        groupBy === "type"
          ? getTypeDisplayLabel(doc)
          : getMonthGroupKey(doc.updated_at || doc.created_at);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(doc);
    });
    const flattened = [];
    let idxCounter = 0;
    for (const [label, items] of buckets.entries()) {
      flattened.push({ type: "header", key: label, label, count: items.length });
      for (const item of items) {
        flattened.push({ type: "item", item, idx: idxCounter++ });
      }
    }
    return flattened;
  }, [documents, groupBy]);

  const rowVirtualizer = useVirtualizer({
    count: viewMode === "list" ? virtualRows.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (virtualRows[index]?.type === "header" ? 36 : 58),
    overscan: 10,
  });

  // Infinite scroll trigger when scrolling near bottom
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !hasNextPage || isFetchingNextPage || isOffline) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 320) {
      fetchNextPage();
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, isOffline]);

  // Actions
  const handleOpenViewer = (item) => {
    const next = new URLSearchParams(searchParams);
    next.set("preview", item.id);
    setSearchParams(next);
  };

  const handleDownloadItems = (items) => {
    items.forEach((item) => {
      const a = document.createElement("a");
      a.href = getDownloadUrl(item.id);
      a.download = item.name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    });
  };

  const handleToggleFavorite = async (item) => {
    if (isOffline) return;
    try {
      await favoritesApi.toggleFile(item.id, !item.is_favorite);
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch {
      // handled cleanly by banner/toast if needed
    }
  };

  const handleFavoriteSelected = async () => {
    if (isOffline) return;
    const targets = documents.filter((d) => selectedSet.has(d.id));
    await Promise.all(
      targets.map((d) => favoritesApi.toggleFile(d.id, !d.is_favorite).catch(() => null))
    );
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const handleCopyShareLink = async (item) => {
    if (isOffline) return;
    try {
      const link = await shareApi.create({ file_id: item.id, expires_in_days: 7, allow_download: true });
      const url = `${window.location.origin}/s/${link.token}`;
      await navigator.clipboard?.writeText(url);
      setUndoToast({ message: `Share link copied for "${item.name}"` });
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (err) {
      setUndoToast({ message: err?.message || "Failed to create share link" });
    }
  };

  const handleDeleteItems = async (items) => {
    if (isOffline || !items.length) return;
    try {
      await Promise.all(items.map((it) => driveApi.deleteFile(it.id)));
      selectionStore.clear();
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      const label = items.length === 1 ? `"${items[0].name}"` : `${items.length} documents`;
      setUndoToast({
        message: `Moved ${label} to Trash`,
        onUndo: async () => {
          await Promise.all(items.map((it) => driveApi.restoreFile(it.id).catch(() => null)));
          queryClient.invalidateQueries({ queryKey: ["documents"] });
        },
      });
    } catch (err) {
      setUndoToast({ message: err?.message || "Delete failed" });
    }
  };

  const handleSubmitRename = async (item) => {
    const cleaned = renameValue.trim();
    setRenamingId(null);
    if (!cleaned || cleaned === item.name || isOffline) return;
    try {
      await driveApi.updateFile(item.id, { name: cleaned });
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (err) {
      setUndoToast({ message: err?.message || "Rename failed" });
    }
  };

  const handleOpenMove = (items) => {
    setMoveTargetItems(items);
    setShowMoveDialog(true);
  };

  const handleConfirmMove = async (targetFolderId) => {
    if (isOffline) return;
    try {
      await Promise.all(
        moveTargetItems.map((it) =>
          driveApi.updateFile(it.id, { folder_id: targetFolderId || "root" })
        )
      );
      setShowMoveDialog(false);
      setMoveTargetItems([]);
      selectionStore.clear();
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      setUndoToast({ message: "Moved successfully" });
    } catch (err) {
      setUndoToast({ message: err?.message || "Move failed" });
    }
  };

  const handleShowInFolder = (item) => {
    if (item.folder_id) navigate(`/drive/${item.folder_id}`);
    else navigate("/drive");
  };

  const handleUploadDocuments = (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) {
      uploadManager.enqueueFiles(files, folderId !== "all" ? folderId : null);
      setIsUploadTrayOpen(true);
    }
    e.target.value = "";
  };

  const activeFilterCount =
    (dateFrom ? 1 : 0) +
    (dateTo ? 1 : 0) +
    (minSize ? 1 : 0) +
    (maxSize ? 1 : 0) +
    (folderId !== "all" ? 1 : 0) +
    (favouritesOnly ? 1 : 0);

  return (
    <AppShell
      activeNav="documents"
      onSearchChange={setSearchInput}
      onUploadFilesClick={() => uploadInputRef.current?.click()}
      activeUploadsCount={activeUploadsCount}
      onToggleUploadTray={() => setIsUploadTrayOpen((v) => !v)}
    >
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden relative">
        <input
          ref={uploadInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleUploadDocuments}
        />

        {/* Offline Banner inside Documents */}
        {isOffline && (
          <div className="bg-marigold/15 border-b border-marigold/30 px-4 sm:px-6 py-1.5 text-xs text-ink flex items-center gap-2 shrink-0">
            <WifiOff className="w-3.5 h-3.5 text-marigold shrink-0" />
            <span>Offline — showing cached documents. Actions requiring the server are paused.</span>
          </div>
        )}

        {/* Top Bar: Title, Search, Sort, View & Grouping Controls */}
        <header className="bg-sheet border-b border-rule px-4 sm:px-6 py-2.5 space-y-2.5 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-ink" />
              <h1 className="text-sm font-semibold text-ink">Documents</h1>
              {typeof subtypeCounts.all === "number" && (
                <span className="text-xs text-slate tabular-nums">
                  {subtypeCounts.all.toLocaleString()}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Search inside Documents */}
              <div className="relative flex items-center">
                <SearchIcon className="w-3.5 h-3.5 text-slate absolute left-2.5 pointer-events-none" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search documents..."
                  aria-label="Search documents"
                  className="h-8 pl-8 pr-7 w-44 sm:w-56 bg-fog border border-rule rounded-btn text-xs text-ink placeholder:text-slate outline-none focus:border-ink"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput("")}
                    aria-label="Clear search"
                    className="absolute right-1.5 text-slate hover:text-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Filters Toggle */}
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`h-8 px-2.5 rounded-btn border text-xs flex items-center gap-1.5 transition-colors ${
                  showFilters || activeFilterCount > 0
                    ? "bg-ink text-sheet border-ink"
                    : "bg-fog border-rule text-ink hover:bg-sheet"
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
              </button>

              {/* Sort Field & Direction */}
              <div className="flex items-center border border-rule rounded-btn bg-fog h-8 overflow-hidden">
                <select
                  aria-label="Sort documents by"
                  value={sortBy}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSortBy(next);
                    updatePref({ documentsSort: next });
                  }}
                  className="bg-transparent px-2 text-xs text-ink outline-none cursor-pointer"
                >
                  <option value="modified">Modified</option>
                  <option value="name">Name</option>
                  <option value="size">Size</option>
                  <option value="type">Type</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const next = sortOrder === "asc" ? "desc" : "asc";
                    setSortOrder(next);
                    updatePref({ documentsOrder: next });
                  }}
                  aria-label={`Sort order: ${sortOrder === "asc" ? "Ascending" : "Descending"}`}
                  className="px-2 h-full border-l border-rule text-slate hover:text-ink"
                >
                  {sortOrder === "asc" ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
                </button>
              </div>

              {/* Grouping Selector */}
              <div className="hidden md:flex items-center border border-rule rounded-btn bg-fog h-8 px-2 gap-1 text-xs">
                <Layers className="w-3.5 h-3.5 text-slate" />
                <select
                  aria-label="Group documents by"
                  value={groupBy}
                  onChange={(e) => {
                    const next = e.target.value;
                    setGroupBy(next);
                    updatePref({ documentsGroupBy: next });
                  }}
                  className="bg-transparent text-xs text-ink outline-none cursor-pointer"
                >
                  <option value="none">No grouping</option>
                  <option value="type">Group by type</option>
                  <option value="month">Group by month</option>
                </select>
              </div>

              {/* View Mode Switcher */}
              <div className="flex items-center border border-rule rounded-btn overflow-hidden h-8">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("list");
                    updatePref({ documentsView: "list" });
                  }}
                  aria-label="List view"
                  className={`px-2 h-full ${viewMode === "list" ? "bg-fog text-ink" : "bg-sheet text-slate hover:text-ink"}`}
                >
                  <LayoutList className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewMode("grid");
                    updatePref({ documentsView: "grid" });
                  }}
                  aria-label="Grid view"
                  className={`px-2 h-full border-l border-rule ${viewMode === "grid" ? "bg-fog text-ink" : "bg-sheet text-slate hover:text-ink"}`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {/* Subtype Filter Chips with Counts */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none" role="tablist" aria-label="Document types">
            {SUBTYPE_CHIPS.map((chip) => {
              const count = subtypeCounts[chip.key];
              const selected = activeSubtype === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setActiveSubtype(chip.key);
                    selectionStore.clear();
                  }}
                  className={`px-2.5 py-1 rounded-btn text-xs whitespace-nowrap transition-colors flex items-center gap-1.5 border ${
                    selected
                      ? "bg-ink text-sheet border-ink font-medium"
                      : "bg-fog text-slate hover:text-ink border-rule"
                  }`}
                >
                  <span>{chip.label}</span>
                  {typeof count === "number" && (
                    <span className={`text-[10px] tabular-nums ${selected ? "text-sheet/80" : "text-slate"}`}>
                      {count.toLocaleString()}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Expandable Filters Panel */}
          {showFilters && (
            <div className="pt-2 border-t border-rule flex flex-wrap items-end gap-3 text-xs">
              <div>
                <label className="block text-[11px] text-slate mb-1">From date</label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="h-7 px-2 bg-fog border border-rule rounded-btn text-ink outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate mb-1">To date</label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="h-7 px-2 bg-fog border border-rule rounded-btn text-ink outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate mb-1">Min size (bytes)</label>
                <input
                  type="number"
                  min={0}
                  value={minSize}
                  onChange={(e) => setMinSize(e.target.value)}
                  placeholder="0"
                  className="h-7 w-28 px-2 bg-fog border border-rule rounded-btn text-ink outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate mb-1">Max size (bytes)</label>
                <input
                  type="number"
                  min={0}
                  value={maxSize}
                  onChange={(e) => setMaxSize(e.target.value)}
                  placeholder="Any"
                  className="h-7 w-28 px-2 bg-fog border border-rule rounded-btn text-ink outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate mb-1">Folder</label>
                <select
                  value={folderId}
                  onChange={(e) => setFolderId(e.target.value)}
                  className="h-7 px-2 bg-fog border border-rule rounded-btn text-ink outline-none"
                >
                  <option value="all">All folders</option>
                  <option value="root">My Drive (Root)</option>
                  {(Array.isArray(foldersList) ? foldersList : []).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
              <label className="h-7 flex items-center gap-1.5 cursor-pointer select-none px-2 rounded-btn border border-rule bg-fog">
                <input
                  type="checkbox"
                  checked={favouritesOnly}
                  onChange={(e) => setFavouritesOnly(e.target.checked)}
                />
                <span>Favorites only</span>
              </label>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom("");
                    setDateTo("");
                    setMinSize("");
                    setMaxSize("");
                    setFolderId("all");
                    setFavouritesOnly(false);
                  }}
                  className="h-7 px-2.5 text-slate hover:text-ink underline"
                >
                  Reset filters
                </button>
              )}
            </div>
          )}
        </header>

        {/* Selection Bar */}
        <SelectionBar
          allItems={documents}
          disabled={isOffline}
          onDownload={() => handleDownloadItems(documents.filter((d) => selectedSet.has(d.id)))}
          onShare={() => {
            const first = documents.find((d) => selectedSet.has(d.id));
            if (first) setShareItem(first);
          }}
          onFavorite={handleFavoriteSelected}
          onMove={() => handleOpenMove(documents.filter((d) => selectedSet.has(d.id)))}
          onDelete={() => handleDeleteItems(documents.filter((d) => selectedSet.has(d.id)))}
        />

        {/* Workspace Content + Details Panel */}
        <div className="flex-1 flex overflow-hidden">
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto"
          >
            {isLoading && documents.length === 0 ? (
              <DocumentSkeletonRows />
            ) : isError && documents.length === 0 ? (
              <div className="h-full min-h-[340px] flex flex-col items-center justify-center p-8 text-center">
                <AlertCircle className="w-8 h-8 text-fault mb-2" />
                <h2 className="text-sm font-semibold text-ink mb-1">Couldn't load documents</h2>
                <p className="text-xs text-slate max-w-sm mb-4">
                  {error?.message || "Please check your connection and try again."}
                </p>
                <button
                  type="button"
                  onClick={() => refetch()}
                  className="px-3.5 py-2 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90 flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : documents.length === 0 ? (
              <div className="h-full min-h-[340px] flex flex-col items-center justify-center p-8 text-center">
                <div className="w-12 h-12 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                  <FileText className="w-6 h-6 text-slate" />
                </div>
                <h2 className="text-sm font-semibold text-ink mb-1">No documents yet</h2>
                <p className="text-xs text-slate max-w-sm mb-4">
                  No documents yet. PDFs, Office files and other files you upload will appear here.
                </p>
                {!isOffline && (
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    className="px-3.5 py-2 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90 flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Upload files</span>
                  </button>
                )}
              </div>
            ) : viewMode === "list" ? (
              <div
                className="relative w-full"
                style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
              >
                {rowVirtualizer.getVirtualItems().map((vRow) => {
                  const row = virtualRows[vRow.index];
                  if (!row) return null;

                  if (row.type === "header") {
                    return (
                      <div
                        key={`hdr-${row.key}`}
                        className="absolute left-0 right-0 px-4 sm:px-6 h-9 bg-fog/95 border-b border-rule flex items-center justify-between text-xs font-semibold text-ink z-10"
                        style={{ top: `${vRow.start}px` }}
                      >
                        <span>{row.label}</span>
                        <span className="text-[11px] text-slate tabular-nums">{row.count}</span>
                      </div>
                    );
                  }

                  const item = row.item;
                  return (
                    <DocumentListRow
                      key={item.id}
                      item={item}
                      index={row.idx}
                      allItems={documents}
                      style={{ top: `${vRow.start}px`, height: "58px" }}
                      isRenaming={renamingId === item.id}
                      renameValue={renameValue}
                      onRenameChange={setRenameValue}
                      onRenameSubmit={() => handleSubmitRename(item)}
                      onRenameCancel={() => setRenamingId(null)}
                      onOpen={() => handleOpenViewer(item)}
                      onFavorite={() => handleToggleFavorite(item)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setContextMenu({ x: e.clientX, y: e.clientY, item });
                      }}
                    />
                  );
                })}
              </div>
            ) : (
              <div className="p-4 sm:p-6 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
                {documents.map((item, idx) => (
                  <DocumentGridCard
                    key={item.id}
                    item={item}
                    index={idx}
                    allItems={documents}
                    onOpen={() => handleOpenViewer(item)}
                    onFavorite={() => handleToggleFavorite(item)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ x: e.clientX, y: e.clientY, item });
                    }}
                  />
                ))}
              </div>
            )}

            {hasNextPage && (
              <div className="py-4 flex justify-center">
                <button
                  type="button"
                  disabled={isFetchingNextPage || isOffline}
                  onClick={() => fetchNextPage()}
                  className="px-4 py-1.5 text-xs bg-sheet border border-rule rounded-btn text-ink hover:bg-fog disabled:opacity-50"
                >
                  {isFetchingNextPage ? "Loading more..." : "Load more documents"}
                </button>
              </div>
            )}
          </div>

          {detailsItem && (
            <DetailsPanel
              item={detailsItem}
              folderPathName={detailsItem.folder_path || "My Drive"}
              onClose={() => setDetailsItem(null)}
            />
          )}
        </div>

        {/* Context / Overflow Menu */}
        <ContextMenu
          position={contextMenu ? { x: contextMenu.x, y: contextMenu.y } : null}
          onClose={() => setContextMenu(null)}
          isFolder={false}
          isFavorite={Boolean(contextMenu?.item?.is_favorite)}
          isOffline={isOffline}
          onPreview={() => contextMenu?.item && handleOpenViewer(contextMenu.item)}
          onDownload={() => contextMenu?.item && handleDownloadItems([contextMenu.item])}
          onFavorite={() => contextMenu?.item && handleToggleFavorite(contextMenu.item)}
          onShare={() => contextMenu?.item && setShareItem(contextMenu.item)}
          onCopyLink={() => contextMenu?.item && handleCopyShareLink(contextMenu.item)}
          onShowInFolder={() => contextMenu?.item && handleShowInFolder(contextMenu.item)}
          onRename={() => {
            if (!contextMenu?.item || isOffline) return;
            setRenamingId(contextMenu.item.id);
            setRenameValue(contextMenu.item.name);
          }}
          onMove={() => contextMenu?.item && handleOpenMove([contextMenu.item])}
          onDetails={() => contextMenu?.item && setDetailsItem(contextMenu.item)}
          onDelete={() => contextMenu?.item && handleDeleteItems([contextMenu.item])}
        />

        {/* Move Dialog */}
        <MoveDialog
          isOpen={showMoveDialog}
          onClose={() => setShowMoveDialog(false)}
          onMove={handleConfirmMove}
          itemsToMoveCount={moveTargetItems.length || 1}
        />

        {/* Share Dialog */}
        <ShareDialog
          isOpen={Boolean(shareItem)}
          onClose={() => setShareItem(null)}
          item={shareItem}
          onToast={(msg) => setUndoToast({ message: msg })}
        />

        {/* Viewer Overlay */}
        <Suspense fallback={null}>
          <PreviewOverlay
            items={documents}
            onItemDeleted={() => queryClient.invalidateQueries({ queryKey: ["documents"] })}
            onItemUpdated={() => queryClient.invalidateQueries({ queryKey: ["documents"] })}
          />
        </Suspense>

        {/* Upload Tray */}
        <UploadTray isOpen={isUploadTrayOpen} onClose={() => setIsUploadTrayOpen(false)} />

        {/* Undo Toast */}
        {undoToast && (
          <UndoToast
            message={undoToast.message}
            onUndo={undoToast.onUndo}
            onClose={() => setUndoToast(null)}
          />
        )}
      </div>
    </AppShell>
  );
}

function DocumentThumbnail({ item, size = "sm", className = "w-8 h-8 rounded object-cover" }) {
  const isPdf = (item.subtype || "").toLowerCase() === "pdf" || item.mime_type === "application/pdf";
  if (isPdf || item.has_thumbnail) {
    return (
      <OptimizedImage
        file={item}
        size={size}
        className={className}
        fallback={<FileTypeIcon mimeType={item.mime_type} fileName={item.name} className="w-5 h-5" />}
      />
    );
  }
  return <FileTypeIcon mimeType={item.mime_type} fileName={item.name} className="w-5 h-5" />;
}

function DocumentListRow({
  item,
  index,
  allItems,
  style,
  isRenaming,
  renameValue,
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onOpen,
  onFavorite,
  onContextMenu,
}) {
  const isSelected = useIsItemSelected(item.id);
  const dateFormat = preferencesStore.get().dateFormat || "MMM D, YYYY";

  const handleRowClick = (e) => {
    if (e.target.closest("button") || e.target.closest("input")) return;
    if (e.shiftKey) {
      selectionStore.selectRange(item.id, allItems);
    } else if (e.ctrlKey || e.metaKey) {
      selectionStore.toggle(item.id);
    } else {
      onOpen();
    }
  };

  return (
    <div
      role="row"
      aria-selected={isSelected}
      style={style}
      onClick={handleRowClick}
      onContextMenu={onContextMenu}
      className={`absolute left-0 right-0 px-4 sm:px-6 border-b border-rule flex items-center gap-3 text-xs cursor-pointer transition-colors ${
        isSelected ? "bg-marigold/10" : index % 2 === 0 ? "bg-sheet hover:bg-fog/80" : "bg-sheet/80 hover:bg-fog/80"
      }`}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          selectionStore.toggle(item.id);
        }}
        aria-label={`Select ${item.name}`}
        className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center ${
          isSelected ? "bg-ink border-ink text-sheet" : "border-rule hover:border-ink"
        }`}
      >
        {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
      </button>

      <div className="w-8 h-8 rounded bg-fog border border-rule flex items-center justify-center shrink-0 overflow-hidden">
        <DocumentThumbnail item={item} size="sm" className="w-full h-full object-cover" />
      </div>

      <div className="flex-1 min-w-0">
        {isRenaming ? (
          <input
            type="text"
            autoFocus
            value={renameValue}
            onChange={(e) => onRenameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onRenameSubmit();
              if (e.key === "Escape") onRenameCancel();
            }}
            onBlur={onRenameSubmit}
            className="w-full max-w-sm px-2 py-0.5 bg-fog border border-ink rounded text-xs text-ink outline-none"
          />
        ) : (
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-medium text-ink truncate" title={item.name}>
              {middleTruncate(item.name, 48)}
            </span>
            <span className="px-1.5 py-0.5 text-[10px] rounded bg-fog border border-rule text-slate shrink-0">
              {getTypeDisplayLabel(item)}
            </span>
            {item.source === "imported" && (
              <span className="px-1.5 py-0.5 text-[10px] rounded bg-fog border border-rule text-slate shrink-0 hidden sm:inline">
                Imported
              </span>
            )}
            {item.is_shared && <Share2 className="w-3 h-3 text-slate shrink-0" title="Shared via link" />}
          </div>
        )}
        <div className="flex items-center gap-2 text-[11px] text-slate truncate">
          <Folder className="w-3 h-3 shrink-0" />
          <span className="truncate">{item.folder_path || "My Drive"}</span>
        </div>
      </div>

      <div className="hidden sm:block w-20 text-right text-slate tabular-nums shrink-0">
        {formatBytes(item.size)}
      </div>

      <div className="hidden md:block w-28 text-right text-slate tabular-nums shrink-0">
        {formatDateWithPref(item.updated_at || item.created_at, dateFormat)}
      </div>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onFavorite();
        }}
        aria-label={item.is_favorite ? "Remove favorite" : "Add favorite"}
        className="p-1.5 text-slate hover:text-marigold shrink-0"
      >
        <Star className={`w-3.5 h-3.5 ${item.is_favorite ? "fill-marigold text-marigold" : ""}`} />
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onContextMenu(e);
        }}
        aria-label={`Actions for ${item.name}`}
        className="p-1.5 text-slate hover:text-ink rounded hover:bg-fog shrink-0"
      >
        <MoreVertical className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

function DocumentGridCard({ item, allItems, onOpen, onFavorite, onContextMenu }) {
  const isSelected = useIsItemSelected(item.id);
  return (
    <div
      role="gridcell"
      aria-selected={isSelected}
      onClick={(e) => {
        if (e.target.closest("button")) return;
        if (e.shiftKey) selectionStore.selectRange(item.id, allItems);
        else if (e.ctrlKey || e.metaKey) selectionStore.toggle(item.id);
        else onOpen();
      }}
      onContextMenu={onContextMenu}
      className={`bg-sheet border rounded-panel p-3 flex flex-col gap-2 cursor-pointer transition-colors relative ${
        isSelected ? "border-marigold ring-1 ring-marigold" : "border-rule hover:border-slate/60"
      }`}
    >
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            selectionStore.toggle(item.id);
          }}
          aria-label={`Select ${item.name}`}
          className={`w-4 h-4 rounded-full border flex items-center justify-center ${
            isSelected ? "bg-ink border-ink text-sheet" : "border-rule hover:border-ink"
          }`}
        >
          {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFavorite();
            }}
            aria-label={item.is_favorite ? "Remove favorite" : "Add favorite"}
            className="p-1 text-slate hover:text-marigold"
          >
            <Star className={`w-3.5 h-3.5 ${item.is_favorite ? "fill-marigold text-marigold" : ""}`} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu(e);
            }}
            aria-label={`Actions for ${item.name}`}
            className="p-1 text-slate hover:text-ink"
          >
            <MoreVertical className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="h-24 rounded bg-fog border border-rule flex items-center justify-center overflow-hidden">
        <DocumentThumbnail item={item} size="sm" className="w-full h-full object-cover" />
      </div>

      <div className="space-y-0.5 min-w-0">
        <p className="text-xs font-medium text-ink truncate" title={item.name}>
          {middleTruncate(item.name, 28)}
        </p>
        <div className="flex items-center justify-between text-[11px] text-slate">
          <span>{getTypeDisplayLabel(item)}</span>
          <span className="tabular-nums">{formatBytes(item.size)}</span>
        </div>
      </div>
    </div>
  );
}
