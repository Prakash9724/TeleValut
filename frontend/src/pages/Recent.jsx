import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Clock,
  LayoutList,
  LayoutGrid,
  RefreshCw,
  FolderInput,
  Star,
  Trash2,
  Download,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { authApi, driveApi } from "../lib/api";
import { ItemTable } from "../components/item-view/ItemTable";
import { ItemGrid } from "../components/item-view/ItemGrid";
import { PreviewOverlay } from "../features/preview/PreviewOverlay";
import { groupItemsByRecency } from "../lib/search-utils";
import { MoveDialog } from "../components/move-dialog";
import { UndoToast } from "../components/undo-toast";

export default function Recent() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [files, setFiles] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [viewMode, setViewMode] = useState("list");
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [undoToast, setUndoToast] = useState(null);

  const fetchRecent = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const token = authApi.getToken();
      const res = await fetch("/api/files?limit=100", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to load recent files");
      const data = await res.json();
      setFiles(data.files || []);
    } catch (err) {
      setError(err.message || "Failed to load recent items");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRecent();
  }, [fetchRecent]);

  // Group files into chronological buckets
  const recentGroups = useMemo(() => {
    return groupItemsByRecency(files);
  }, [files]);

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
    if (selectedIds.size === files.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(files.map((f) => f.id)));
    }
  };

  const handleBulkDownload = () => {
    const token = authApi.getToken();
    selectedIds.forEach((id) => {
      const f = files.find((item) => item.id === id);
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

  const handleBulkDelete = async () => {
    const count = selectedIds.size;
    if (confirm(`Move ${count} item${count > 1 ? "s" : ""} to trash?`)) {
      try {
        for (const id of selectedIds) {
          await driveApi.deleteFile(id);
        }
        setUndoToast({
          message: `${count} item${count > 1 ? "s" : ""} moved to trash`,
        });
        setSelectedIds(new Set());
        fetchRecent();
      } catch (err) {
        alert("Failed to delete items: " + err.message);
      }
    }
  };

  return (
    <AppShell activeNav="recent">
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden select-none relative">
        {/* Top Header */}
        <div className="h-12 bg-sheet border-b border-rule flex items-center justify-between px-6 shrink-0">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-semibold text-ink">Recent</h1>
            <span className="text-xs text-slate tabular-nums">({files.length})</span>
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

        {/* Action Bar */}
        {selectedIds.size > 0 && (
          <div className="h-11 bg-ink text-sheet px-6 flex items-center justify-between z-20 shrink-0 shadow">
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold">{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-sheet/70 hover:text-sheet underline ml-2"
              >
                Clear
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleBulkDownload}
                className="p-1.5 hover:bg-sheet/20 rounded text-sheet flex items-center gap-1 text-xs"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Download</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMoveDialog(true)}
                className="p-1.5 hover:bg-sheet/20 rounded text-sheet flex items-center gap-1 text-xs"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Move</span>
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="p-1.5 hover:bg-fault rounded text-sheet flex items-center gap-1 text-xs transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Delete</span>
              </button>
            </div>
          </div>
        )}

        {/* Content View */}
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate gap-2 text-xs">
              <RefreshCw className="w-6 h-6 animate-spin" />
              <span>Loading recent files...</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-64 text-center text-xs p-4">
              <span className="text-fault font-semibold mb-2">{error}</span>
              <button
                type="button"
                onClick={fetchRecent}
                className="px-3 py-1 bg-sheet border border-rule rounded-btn text-ink hover:bg-fog"
              >
                Retry
              </button>
            </div>
          ) : files.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-center max-w-sm mx-auto text-slate">
              <div className="w-16 h-16 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                <Clock className="w-8 h-8 text-slate/50" />
              </div>
              <h3 className="text-sm font-semibold text-ink mb-1">No recent items</h3>
              <p className="text-xs text-slate">
                Files you upload or modify will appear here grouped chronologically.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-rule/60">
              {recentGroups.map((group) => (
                <section key={group.label} className="py-2">
                  <div className="px-6 py-1.5 bg-fog/60 text-xs font-semibold text-slate uppercase tracking-wider">
                    {group.label} ({group.items.length})
                  </div>
                  {viewMode === "list" ? (
                    <ItemTable
                      items={group.items}
                      selectedIds={selectedIds}
                      onToggleSelect={handleToggleSelect}
                      onSelectAll={handleSelectAll}
                      onItemDoubleClick={(it) => setSearchParams({ preview: it.id })}
                    />
                  ) : (
                    <ItemGrid
                      items={group.items}
                      selectedIds={selectedIds}
                      onToggleSelect={handleToggleSelect}
                      onItemDoubleClick={(it) => setSearchParams({ preview: it.id })}
                    />
                  )}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      <PreviewOverlay
        items={files}
        onItemDeleted={(id) => setFiles((prev) => prev.filter((f) => f.id !== id))}
      />

      <MoveDialog
        isOpen={showMoveDialog}
        itemIds={Array.from(selectedIds)}
        onClose={() => setShowMoveDialog(false)}
        onMoved={() => {
          setShowMoveDialog(false);
          setSelectedIds(new Set());
          fetchRecent();
        }}
      />

      {undoToast && (
        <UndoToast message={undoToast.message} onClose={() => setUndoToast(null)} />
      )}
    </AppShell>
  );
}

