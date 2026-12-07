import React, { useCallback, useEffect, useMemo, useState, Suspense, lazy } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import {
  Search as SearchIcon,
  Filter,
  X,
  LayoutList,
  LayoutGrid,
  RefreshCw,
  FolderInput,
  Trash2,
  Download,
  AlertCircle,
  Folder,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { authApi, driveApi, searchApi } from "../lib/api";
import { parseSearchFilters, filtersToSearchParams, splitMatch } from "../lib/search-utils";
import { getFileCategory, FileTypeIcon } from "../features/media/FileTypeIcon";
import { ItemTable } from "../components/item-view/ItemTable";
import { ItemGrid } from "../components/item-view/ItemGrid";
import { MoveDialog } from "../components/move-dialog";
import { UndoToast } from "../components/undo-toast";
import { FEATURES } from "../lib/features";
import { SelectionBar } from "../components/selection-bar";
import { selectionStore, useSelectedCount, useSelectedIds } from "../lib/selection-store";

const PreviewOverlay = lazy(() =>
  import("../features/preview/PreviewOverlay").then((m) => ({ default: m.PreviewOverlay }))
);

export default function Search() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const activeFilters = useMemo(() => parseSearchFilters(searchParams), [searchParams]);

  const [allFiles, setAllFiles] = useState([]);
  const [folders, setFolders] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [viewMode, setViewMode] = useState("list");
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [undoToast, setUndoToast] = useState(null);

  // Load files from server search API or client-side fallback
  const loadData = useCallback(async (signal) => {
    setIsLoading(true);
    setError(null);
    try {
      if (FEATURES.ENABLE_SERVER_SEARCH) {
        const [searchRes, foldersRes] = await Promise.all([
          searchApi.search({
            q: activeFilters.query,
            category: activeFilters.type,
            from: activeFilters.dateFrom,
            to: activeFilters.dateTo,
            minSize: activeFilters.minSize,
            maxSize: activeFilters.maxSize,
            folderId: activeFilters.folderId,
            limit: 200,
            signal,
          }),
          driveApi.getFolders().catch(() => []),
        ]);
        if (signal?.aborted) return;
        setAllFiles(searchRes.results || searchRes.files || []);
        setFolders(Array.isArray(foldersRes) ? foldersRes : foldersRes.folders || []);
        return;
      }

      const token = authApi.getToken();
      const [filesRes, foldersRes] = await Promise.all([
        fetch("/api/files?limit=500", {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal,
        }),
        driveApi.getFolders(),
      ]);

      if (signal?.aborted) return;
      if (!filesRes.ok) throw new Error("Failed to load files");
      const filesData = await filesRes.json();
      setAllFiles(filesData.files || []);
      setFolders(Array.isArray(foldersRes) ? foldersRes : foldersRes.folders || []);
    } catch (err) {
      if (err?.name === "AbortError") return;
      setError(err.message || "Failed to search");
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, [activeFilters]);

  useEffect(() => {
    const controller = new AbortController();
    loadData(controller.signal);
    return () => controller.abort();
  }, [loadData]);

  // Apply filters to files (server handles filtering when ENABLE_SERVER_SEARCH is true)
  const filteredResults = useMemo(() => {
    if (FEATURES.ENABLE_SERVER_SEARCH) {
      return allFiles;
    }

    const q = activeFilters.query.trim().toLowerCase();
    const type = activeFilters.type;
    const dateFrom = activeFilters.dateFrom ? new Date(activeFilters.dateFrom).getTime() : null;
    const dateTo = activeFilters.dateTo ? new Date(activeFilters.dateTo).getTime() : null;
    const minSize = activeFilters.minSize;
    const maxSize = activeFilters.maxSize;
    const folderId = activeFilters.folderId;

    return allFiles.filter((file) => {
      // Keyword query
      if (q && !file.name.toLowerCase().includes(q)) {
        return false;
      }

      // Type filter
      if (type && type !== "all") {
        const cat = getFileCategory(file.mime_type, file.name);
        if (cat !== type) return false;
      }

      // Date range
      const fileTime = new Date(file.created_at).getTime();
      if (dateFrom && fileTime < dateFrom) return false;
      if (dateTo && fileTime > dateTo + 86400000) return false;

      // Size range
      if (minSize && file.size < minSize) return false;
      if (maxSize && file.size > maxSize) return false;

      // Location folder
      if (folderId && file.folder_id !== folderId) return false;

      return true;
    });
  }, [allFiles, activeFilters]);

  // Update filter helper
  const updateFilter = (key, val) => {
    const next = { ...activeFilters, [key]: val };
    const qs = filtersToSearchParams(next);
    navigate(`/search?${qs}`);
  };

  const removeFilter = (key) => {
    updateFilter(key, key === "type" ? "all" : null);
  };

  // Selection handlers
  const handleToggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedIds.size === filteredResults.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredResults.map((f) => f.id)));
    }
  };

  const handleBulkDownload = () => {
    const token = authApi.getToken();
    selectedIds.forEach((id) => {
      const f = filteredResults.find((item) => item.id === id);
      if (f) {
        const a = document.createElement("a");
        a.href = `/api/files/${id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`;
        a.download = f.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    });
  };

  return (
    <AppShell activeNav="search">
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden select-none relative">
        {/* Top Header & Search Query Bar */}
        <div className="h-12 bg-sheet border-b border-rule flex items-center justify-between px-6 shrink-0">
          <div className="flex items-center gap-2">
            <SearchIcon className="w-4 h-4 text-slate" />
            <h1 className="text-sm font-semibold text-ink truncate max-w-xs sm:max-w-md">
              Search results for "{activeFilters.query || "*"}"
            </h1>
            <span className="text-xs text-slate tabular-nums">({filteredResults.length})</span>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center border border-rule rounded-btn overflow-hidden">
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`p-1.5 ${viewMode === "list" ? "bg-fog text-ink" : "text-slate hover:bg-fog/50"}`}
                title="List view"
              >
                <LayoutList className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                className={`p-1.5 ${viewMode === "grid" ? "bg-fog text-ink" : "text-slate hover:bg-fog/50"}`}
                title="Grid view"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Removable Active Filter Chips & Controls */}
        <div className="bg-sheet/80 border-b border-rule px-6 py-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate font-medium flex items-center gap-1 mr-1">
            <Filter className="w-3.5 h-3.5" />
            <span>Filters:</span>
          </span>

          {/* Type Filter Selector */}
          <select
            value={activeFilters.type}
            onChange={(e) => updateFilter("type", e.target.value)}
            className="bg-fog border border-rule rounded-btn px-2 py-1 text-xs text-ink focus:outline-none"
          >
            <option value="all">All Categories</option>
            <option value="photo">Photos</option>
            <option value="video">Videos</option>
            <option value="audio">Audio</option>
            <option value="document">Documents</option>
            <option value="archive">Archives</option>
            <option value="other">Other</option>
          </select>

          {/* Location Folder Selector */}
          {folders.length > 0 && (
            <select
              value={activeFilters.folderId || ""}
              onChange={(e) => updateFilter("folderId", e.target.value || null)}
              className="bg-fog border border-rule rounded-btn px-2 py-1 text-xs text-ink focus:outline-none"
            >
              <option value="">All Folders</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          )}

          {/* Active Filter Chips */}
          {activeFilters.type !== "all" && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-btn bg-fog border border-rule text-ink font-medium">
              <span>Type: {activeFilters.type}</span>
              <button
                type="button"
                onClick={() => removeFilter("type")}
                className="hover:text-fault p-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {activeFilters.folderId && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-btn bg-fog border border-rule text-ink font-medium">
              <span>
                Folder: {folders.find((f) => f.id === activeFilters.folderId)?.name || "Selected"}
              </span>
              <button
                type="button"
                onClick={() => removeFilter("folderId")}
                className="hover:text-fault p-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
        </div>

        {/* Notice when server-side search is pending */}
        {!FEATURES.ENABLE_SERVER_SEARCH && (
          <div className="bg-fog/60 border-b border-rule/50 px-6 py-1.5 flex items-center gap-2 text-[11px] text-slate">
            <AlertCircle className="w-3.5 h-3.5 text-slate/70" />
            <span>
              Searching in loaded files. Server-side global index is pending backend endpoint (contract documented in BACKEND_GAPS.md).
            </span>
          </div>
        )}

        {/* Action Bar */}
        <SelectionBar
          allItems={filteredResults}
          onDownload={handleBulkDownload}
          onMove={() => setShowMoveDialog(true)}
        />

        {/* Content View */}
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate gap-2 text-xs">
              <RefreshCw className="w-6 h-6 animate-spin" />
              <span>Searching vault...</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-64 text-center text-xs p-4">
              <span className="text-fault font-semibold mb-2">{error}</span>
              <button
                type="button"
                onClick={loadData}
                className="px-3 py-1 bg-sheet border border-rule rounded-btn text-ink hover:bg-fog"
              >
                Retry
              </button>
            </div>
          ) : filteredResults.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-center max-w-sm mx-auto text-slate">
              <div className="w-16 h-16 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                <SearchIcon className="w-8 h-8 text-slate/50" />
              </div>
              <h3 className="text-sm font-semibold text-ink mb-1">No matching results</h3>
              <p className="text-xs text-slate">
                No files match your query "{activeFilters.query}". Try removing filters or searching for different keywords.
              </p>
            </div>
          ) : viewMode === "list" ? (
            <ItemTable
              items={filteredResults}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onSelectAll={handleSelectAll}
              onItemDoubleClick={(it) => setSearchParams({ ...Object.fromEntries(searchParams), preview: it.id })}
              highlightQuery={activeFilters.query}
            />
          ) : (
            <ItemGrid
              items={filteredResults}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onItemDoubleClick={(it) => setSearchParams({ ...Object.fromEntries(searchParams), preview: it.id })}
            />
          )}
        </div>
      </div>

      {searchParams.get("preview") && (
        <Suspense fallback={null}>
          <PreviewOverlay
            items={filteredResults}
            onItemDeleted={(id) => setAllFiles((prev) => prev.filter((f) => f.id !== id))}
          />
        </Suspense>
      )}

      <MoveDialog
        isOpen={showMoveDialog}
        itemIds={Array.from(selectedIds)}
        onClose={() => setShowMoveDialog(false)}
        onMoved={() => {
          setShowMoveDialog(false);
          setSelectedIds(new Set());
          loadData();
        }}
      />

      {undoToast && (
        <UndoToast message={undoToast.message} onClose={() => setUndoToast(null)} />
      )}
    </AppShell>
  );
}

