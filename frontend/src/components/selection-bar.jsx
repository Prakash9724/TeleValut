import React, { useEffect, useState } from "react";
import { X, Download, Trash2, FolderInput, CheckSquare, Share2, Star } from "lucide-react";
import { useSelectedCount, selectionStore } from "../lib/selection-store";
import { m, AnimatePresence, getSelectionBarTransition } from "../lib/motion";

export function SelectionBar({
  allItems = [],
  onDownload,
  onShare,
  onFavorite,
  onMove,
  onDelete,
  disabled = false,
}) {
  const count = useSelectedCount();
  const [isMobile, setIsMobile] = useState(
    typeof window !== "undefined" ? window.innerWidth < 640 : false
  );

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 640);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  const isAllSelected = count === allItems.length && allItems.length > 0;

  return (
    <AnimatePresence>
      {count > 0 && (
        <m.div
          key="selection-bar"
          {...getSelectionBarTransition(isMobile)}
          role="toolbar"
          aria-label="Selection actions"
          className={`z-30 w-full bg-sheet border-rule px-4 sm:px-6 py-2.5 flex items-center justify-between shadow-xs text-xs text-ink ${
            isMobile
              ? "fixed bottom-0 left-0 right-0 border-t shadow-lg"
              : "sticky top-0 border-b"
          }`}
        >
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => selectionStore.clear()}
              className="p-1 text-slate hover:text-ink rounded hover:bg-fog"
              title="Clear selection (Esc)"
              aria-label="Clear selection"
            >
              <X className="w-4 h-4" />
            </button>
            <span className="font-semibold text-xs tracking-tight tabular-nums">
              {count} {count === 1 ? "item selected" : "items selected"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (isAllSelected) selectionStore.clear();
                else selectionStore.selectAll(allItems);
              }}
              className="px-2.5 py-1 text-slate hover:text-ink hover:bg-fog rounded flex items-center gap-1.5"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{isAllSelected ? "Deselect all" : "Select all"}</span>
            </button>

            {onDownload && (
              <button
                type="button"
                onClick={onDownload}
                className="px-2.5 py-1 text-slate hover:text-ink hover:bg-fog rounded flex items-center gap-1.5"
                title="Download selected"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Download</span>
              </button>
            )}

            {onShare && (
              <button
                type="button"
                disabled={disabled}
                onClick={onShare}
                className="px-2.5 py-1 text-slate hover:text-ink hover:bg-fog rounded flex items-center gap-1.5 disabled:opacity-40"
                title="Share selected"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Share</span>
              </button>
            )}

            {onFavorite && (
              <button
                type="button"
                disabled={disabled}
                onClick={onFavorite}
                className="px-2.5 py-1 text-slate hover:text-ink hover:bg-fog rounded flex items-center gap-1.5 disabled:opacity-40"
                title="Favorite selected"
              >
                <Star className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Favorite</span>
              </button>
            )}

            {onMove && (
              <button
                type="button"
                disabled={disabled}
                onClick={onMove}
                className="px-2.5 py-1 text-slate hover:text-ink hover:bg-fog rounded flex items-center gap-1.5 disabled:opacity-40"
                title="Move selected"
              >
                <FolderInput className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Move</span>
              </button>
            )}

            {onDelete && (
              <button
                type="button"
                disabled={disabled}
                onClick={onDelete}
                className="px-2.5 py-1 text-fault hover:bg-fault/10 rounded flex items-center gap-1.5 font-medium disabled:opacity-40"
                title="Delete selected (Del)"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            )}
          </div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
