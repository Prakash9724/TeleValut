import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Trash2,
  RotateCcw,
  LayoutList,
  LayoutGrid,
  AlertCircle,
  RefreshCw,
  Info,
  CheckSquare,
  Square,
  X,
} from "lucide-react";
import { AppShell } from "../components/app-shell";
import { driveApi } from "../lib/api";
import { ItemTable } from "../components/item-view/ItemTable";
import { ItemGrid } from "../components/item-view/ItemGrid";
import { PreviewOverlay } from "../features/preview/PreviewOverlay";
import { UndoToast } from "../components/undo-toast";
import { StepUpModal } from "../components/StepUpModal";

function formatFileSize(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function Trash() {
  const [searchParams, setSearchParams] = useSearchParams();

  const [items, setItems] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [viewMode, setViewMode] = useState("list"); // "list" | "grid"
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [undoToast, setUndoToast] = useState(null);

  // Permanent Delete & Empty Confirm Dialogs
  const [showEmptyConfirm, setShowEmptyConfirm] = useState(false);
  const [showStepUpModal, setShowStepUpModal] = useState(false);
  const [stepUpAction, setStepUpAction] = useState("empty");
  const [emptyTypedInput, setEmptyTypedInput] = useState("");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Sorting: Default soonest to expire first (days_remaining asc)
  const [sortField, setSortField] = useState("days_remaining");
  const [sortDirection, setSortDirection] = useState("asc");

  const fetchTrash = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await driveApi.getTrash();
      setItems(data.items || []);
    } catch (err) {
      setError(err.message || "Failed to load trash");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTrash();
  }, [fetchTrash]);

  // Sorted items (soonest to expire first by default)
  const sortedItems = useMemo(() => {
    const list = [...items];
    list.sort((a, b) => {
      let valA = a[sortField];
      let valB = b[sortField];

      if (sortField === "days_remaining") {
        valA = a.days_remaining ?? 999;
        valB = b.days_remaining ?? 999;
      } else if (sortField === "size") {
        valA = a.size ?? 0;
        valB = b.size ?? 0;
      } else if (sortField === "name") {
        valA = (a.name || "").toLowerCase();
        valB = (b.name || "").toLowerCase();
      }

      if (valA < valB) return sortDirection === "asc" ? -1 : 1;
      if (valA > valB) return sortDirection === "asc" ? 1 : -1;
      return 0;
    });
    return list;
  }, [items, sortField, sortDirection]);

  // Multi-selection handlers
  const handleToggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedIds.size === items.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((i) => i.id)));
    }
  };

  // Restore action
  const handleRestoreSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;

    try {
      for (const id of ids) {
        const item = items.find((i) => i.id === id);
        if (item?.type === "folder") {
          await driveApi.restoreFolder(id);
        } else {
          await driveApi.restoreFile(id);
        }
      }

      setUndoToast({
        message: `Restored ${ids.length} item${ids.length > 1 ? "s" : ""}`,
      });
      setSelectedIds(new Set());
      fetchTrash();
    } catch (err) {
      alert("Failed to restore: " + err.message);
    }
  };

  // Permanent Delete Selected
  const handlePermanentDeleteSelected = async (stepUpToken = null) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;

    try {
      for (const id of ids) {
        const item = items.find((i) => i.id === id);
        if (item?.type === "folder") {
          await driveApi.permanentlyDeleteFolder(id, stepUpToken);
        } else {
          await driveApi.permanentlyDeleteFile(id, false, stepUpToken);
        }
      }
      setShowDeleteConfirm(false);
      setShowStepUpModal(false);
      setSelectedIds(new Set());
      fetchTrash();
    } catch (err) {
      if (err.status === 403 || err.message?.toLowerCase().includes("step-up")) {
        setShowDeleteConfirm(false);
        setStepUpAction("delete");
        setShowStepUpModal(true);
      } else {
        alert("Failed to delete permanently: " + err.message);
      }
    }
  };

  // Empty Trash
  const handleEmptyTrash = async (stepUpToken = null) => {
    try {
      await driveApi.emptyTrash(stepUpToken);
      setShowEmptyConfirm(false);
      setShowStepUpModal(false);
      setEmptyTypedInput("");
      setSelectedIds(new Set());
      fetchTrash();
      setUndoToast({ message: "Trash emptied" });
    } catch (err) {
      if (err.status === 403 || err.message?.toLowerCase().includes("step-up")) {
        setShowEmptyConfirm(false);
        setStepUpAction("empty");
        setShowStepUpModal(true);
      } else {
        alert("Failed to empty trash: " + err.message);
      }
    }
  };

  // Stats for permanent deletion dialog
  const selectedItems = items.filter((i) => selectedIds.has(i.id));
  const totalSelectedSize = selectedItems.reduce((sum, it) => sum + (it.size || 0), 0);

  return (
    <AppShell activeNav="trash">
      <div className="flex-1 flex flex-col h-full bg-fog overflow-hidden select-none relative">
        {/* Top Header */}
        <div className="h-12 bg-sheet border-b border-rule flex items-center justify-between px-6 shrink-0">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-semibold text-ink">Trash</h1>
            <span className="text-xs text-slate tabular-nums">({items.length})</span>
          </div>

          <div className="flex items-center gap-2">
            {/* View Mode Toggle */}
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

            {items.length > 0 && (
              <button
                type="button"
                onClick={() => setShowEmptyConfirm(true)}
                className="px-3 py-1 bg-fog hover:bg-fault/10 text-fault rounded-btn text-xs font-medium border border-rule transition-colors"
              >
                Empty trash
              </button>
            )}
          </div>
        </div>

        {/* Quiet Banner: Items removed automatically after 30 days */}
        <div className="bg-fog/80 border-b border-rule/70 px-6 py-2 flex items-center gap-2 text-xs text-slate shrink-0">
          <Info className="w-3.5 h-3.5 text-slate/70" />
          <span>Items in trash are removed automatically after 30 days.</span>
        </div>

        {/* Selection Bar */}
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
                onClick={handleRestoreSelected}
                className="px-3 py-1 bg-sheet/20 hover:bg-sheet/30 rounded text-sheet flex items-center gap-1.5 text-xs font-medium transition-colors"
                title="Restore to original location"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore</span>
              </button>

              <button
                type="button"
                onClick={() => setShowDeleteConfirm(true)}
                className="px-3 py-1 bg-fault hover:opacity-90 rounded text-sheet flex items-center gap-1.5 text-xs font-medium transition-opacity"
                title="Permanently delete"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete forever</span>
              </button>
            </div>
          </div>
        )}

        {/* Content View */}
        <div className="flex-1 overflow-y-auto">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center h-64 text-slate gap-2 text-xs">
              <RefreshCw className="w-6 h-6 animate-spin" />
              <span>Loading trash...</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-64 text-center text-xs p-4">
              <span className="text-fault font-semibold mb-2">{error}</span>
              <button
                type="button"
                onClick={fetchTrash}
                className="px-3 py-1 bg-sheet border border-rule rounded-btn text-ink hover:bg-fog"
              >
                Retry
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-center max-w-sm mx-auto text-slate">
              <div className="w-16 h-16 rounded-full bg-sheet border border-rule flex items-center justify-center mb-3">
                <Trash2 className="w-8 h-8 text-slate/50" />
              </div>
              <h3 className="text-sm font-semibold text-ink mb-1">Trash is empty</h3>
              <p className="text-xs text-slate">
                Deleted files and folders will appear here for 30 days before being permanently removed.
              </p>
            </div>
          ) : viewMode === "list" ? (
            <ItemTable
              items={sortedItems}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onSelectAll={handleSelectAll}
              onItemDoubleClick={(it) => {
                if (it.type !== "folder") {
                  setSearchParams({ preview: it.id });
                }
              }}
              isTrashView={true}
              sortField={sortField}
              sortDirection={sortDirection}
              onSort={(field) => {
                if (sortField === field) {
                  setSortDirection((d) => (d === "asc" ? "desc" : "asc"));
                } else {
                  setSortField(field);
                  setSortDirection("asc");
                }
              }}
            />
          ) : (
            <ItemGrid
              items={sortedItems}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              onItemDoubleClick={(it) => {
                if (it.type !== "folder") {
                  setSearchParams({ preview: it.id });
                }
              }}
              isTrashView={true}
            />
          )}
        </div>
      </div>

      {/* Preview Overlay (read-only in Trash) */}
      <PreviewOverlay
        items={items.filter((i) => i.type !== "folder")}
        readOnly={true}
      />

      {/* Delete Permanently Confirmation Modal */}
      {showDeleteConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <div className="bg-sheet border border-rule rounded-panel p-6 max-w-sm w-full text-ink shadow-2xl">
            <h3 className="text-sm font-semibold mb-2 text-fault flex items-center gap-2">
              <Trash2 className="w-4 h-4" />
              <span>Permanently delete {selectedIds.size} item{selectedIds.size > 1 ? "s" : ""}?</span>
            </h3>
            <p className="text-xs text-slate mb-2">
              This cannot be undone. Items and telegram storage blocks will be erased immediately.
            </p>
            <p className="text-xs text-slate font-medium tabular-nums mb-4">
              Total space to free: {formatFileSize(totalSelectedSize)}
            </p>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => setShowDeleteConfirm(false)}
                className="px-3 py-1.5 rounded-btn border border-rule text-slate hover:bg-fog"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handlePermanentDeleteSelected}
                className="px-3 py-1.5 bg-fault text-sheet rounded-btn font-medium hover:opacity-90 transition-opacity"
              >
                Delete forever
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Empty Trash Typed Confirmation Modal */}
      {showEmptyConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-ink/50 backdrop-blur-xs flex items-center justify-center p-4 select-none"
        >
          <div className="bg-sheet border border-rule rounded-panel p-6 max-w-sm w-full text-ink shadow-2xl">
            <h3 className="text-sm font-semibold mb-2 text-fault">Empty all items in trash?</h3>
            <p className="text-xs text-slate mb-3">
              All {items.length} items will be permanently erased. To confirm, type{" "}
              <strong className="text-ink font-mono font-bold">EMPTY</strong> below:
            </p>
            <input
              type="text"
              autoFocus
              placeholder="Type EMPTY"
              value={emptyTypedInput}
              onChange={(e) => setEmptyTypedInput(e.target.value)}
              className="w-full h-8 px-2.5 bg-fog border border-rule rounded-input text-xs text-ink mb-4 focus:outline-none focus:border-fault font-mono"
            />
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  setShowEmptyConfirm(false);
                  setEmptyTypedInput("");
                }}
                className="px-3 py-1.5 rounded-btn border border-rule text-slate hover:bg-fog"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={emptyTypedInput !== "EMPTY"}
                onClick={handleEmptyTrash}
                className="px-3 py-1.5 bg-fault text-sheet rounded-btn font-medium hover:opacity-90 disabled:opacity-40 transition-opacity"
              >
                Empty trash
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Undo Toast */}
      {undoToast && (
        <UndoToast message={undoToast.message} onClose={() => setUndoToast(null)} />
      )}

      {/* Step-Up Verification Modal */}
      <StepUpModal
        isOpen={showStepUpModal}
        title={stepUpAction === "empty" ? "Confirm Empty Trash" : "Confirm Permanent Deletion"}
        description={
          stepUpAction === "empty"
            ? "Two-factor authentication is active. Enter your 6-digit authenticator code or recovery code to permanently empty the trash."
            : "Two-factor authentication is active. Enter your 6-digit authenticator code or recovery code to permanently delete selected items."
        }
        onConfirm={(token) => {
          if (stepUpAction === "empty") {
            handleEmptyTrash(token);
          } else {
            handlePermanentDeleteSelected(token);
          }
        }}
        onCancel={() => setShowStepUpModal(false)}
      />
    </AppShell>
  );
}

