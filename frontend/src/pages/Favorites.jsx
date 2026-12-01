import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Star,
  LayoutList,
  LayoutGrid,
  Download,
  FolderInput,
  Trash2,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { favoritesStore } from "../lib/features";
import { authApi, driveApi } from "../lib/api";
import { ItemTable } from "../components/item-view/ItemTable";
import { ItemGrid } from "../components/item-view/ItemGrid";
import { PreviewOverlay } from "../features/preview/PreviewOverlay";
import { MoveDialog } from "../components/move-dialog";
import { UndoToast } from "../components/undo-toast";

export default function Favorites() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [favorites, setFavorites] = useState(favoritesStore.getAll);
  const [viewMode, setViewMode] = useState("list");
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [undoToast, setUndoToast] = useState(null);

  useEffect(() => {
    favoritesStore.syncFromServer();
    return favoritesStore.subscribe((updated) => setFavorites([...updated]));
  }, []);

  const handleToggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedIds.size === favorites.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(favorites.map((f) => f.id)));
    }
  };

  const handleBulkUnstar = () => {
    selectedIds.forEach((id) => {
      const existing = favorites.find((f) => f.id === id);
      favoritesStore.toggle(existing || { id });
    });
    setSelectedIds(new Set());
    setUndoToast({ message: "Removed from favorites" });
  };

  const handleBulkDownload = () => {
    const token = authApi.getToken();
    selectedIds.forEach((id) => {
      const item = favorites.find((f) => f.id === id);
      if (item && !item.isFolder) {
        const a = document.createElement("a");
        a.href = `/api/files/${id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`;
        a.download = item.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    });
  };

  return (
    <AppShell activeNav="favorites">
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden select-none relative">
        {/* Top Header */}
        <div className="h-12 bg-sheet border-b border-rule flex items-center justify-between px-6 shrink-0">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-semibold text-ink">Favorites</h1>
            <span className="text-xs text-slate tabular-nums">({favorites.length})</span>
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
                onClick={handleBulkUnstar}
                className="p-1.5 hover:bg-sheet/20 rounded text-sheet flex items-center gap-1 text-xs"
              >
                <Star className="w-3.5 h-3.5 fill-sheet" />
                <span className="hidden sm:inline">Remove favorite</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMoveDialog(true)}
                className="p-1.5 hover:bg-sheet/20 rounded text-sheet flex items-center gap-1 text-xs"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Move</span>
              </button>
            </div>
          </div>
        )}

        {/* Content View */}
        <div className="flex-1 overflow-y-auto">
          {favorites.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-center max-w-sm mx-auto text-slate">
              <div className="w-16 h-16 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                <Star className="w-8 h-8 text-slate/50" />
              </div>
              <h3 className="text-sm font-semibold text-ink mb-1">No favorites yet</h3>
              <p className="text-xs text-slate">
                Click the star icon next to any file or folder to keep it here for quick access.
              </p>
            </div>
          ) : viewMode === "list" ? (
            <ItemTable
              items={favorites}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onSelectAll={handleSelectAll}
              onItemDoubleClick={(it) => {
                if (it.isFolder) {
                  window.location.href = `/drive/${it.id}`;
                } else {
                  setSearchParams({ preview: it.id });
                }
              }}
            />
          ) : (
            <ItemGrid
              items={favorites}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onItemDoubleClick={(it) => {
                if (it.isFolder) {
                  window.location.href = `/drive/${it.id}`;
                } else {
                  setSearchParams({ preview: it.id });
                }
              }}
            />
          )}
        </div>
      </div>

      <PreviewOverlay
        items={favorites.filter((f) => !f.isFolder)}
        onItemDeleted={(id) => favoritesStore.toggle({ id })}
      />

      <MoveDialog
        isOpen={showMoveDialog}
        itemIds={Array.from(selectedIds)}
        onClose={() => setShowMoveDialog(false)}
        onMoved={() => {
          setShowMoveDialog(false);
          setSelectedIds(new Set());
        }}
      />

      {undoToast && (
        <UndoToast message={undoToast.message} onClose={() => setUndoToast(null)} />
      )}
    </AppShell>
  );
}

