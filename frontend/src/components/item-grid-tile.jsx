import React, { memo, useRef, useCallback } from "react";
import { Folder as FolderIcon, Check, MoreVertical, Star } from "lucide-react";
import { useIsItemSelected, selectionStore } from "../lib/selection-store";
import { useItemInteractions } from "../lib/item-interaction";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { OptimizedImage } from "./optimized-image";
import { formatBytes } from "../lib/formatters";

export const ItemGridTile = memo(function ItemGridTile({
  item,
  index,
  allItems = [],
  onOpen,
  onContextMenu,
  onPrefetch,
  isFavorite = false,
  onToggleFavorite,
  shouldStagger = false,
}) {
  const isSelected = useIsItemSelected(item.id);
  const hoverTimerRef = useRef(null);
  const isProblem = Boolean(
    item.is_missing ||
    item.is_lost ||
    (item.consecutive_failures > 0 && item.last_check_result && item.last_check_result !== "ok")
  );

  const {
    handleCheckboxClick,
    handleNameOrIconClick,
    handleRowClick,
    handleDoubleClick,
    handleContextMenu,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handleTouchStart,
    handleTouchEnd,
    handleKeyDown,
    isFocused,
    setIsFocused,
  } = useItemInteractions({
    item,
    index,
    allItems,
    onOpen,
    onContextMenu,
  });

  const handlePointerEnter = useCallback(() => {
    if (item.isFolder && onPrefetch) {
      hoverTimerRef.current = setTimeout(() => {
        onPrefetch(item.id);
      }, 120);
    }
  }, [item.isFolder, item.id, onPrefetch]);

  const handlePointerLeave = useCallback(() => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const inSelectionMode = selectionStore.getCount() > 0;

  return (
    <div
      role="gridcell"
      aria-selected={isSelected}
      tabIndex={0}
      onFocus={() => {
        setIsFocused(true);
        if (item.isFolder && onPrefetch) onPrefetch(item.id);
      }}
      onBlur={() => setIsFocused(false)}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={handleRowClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      style={
        shouldStagger && index < 12
          ? {
              animation: `rowStaggerIn 140ms cubic-bezier(0.05, 0.7, 0.1, 1) ${index * 20}ms backwards`,
            }
          : undefined
      }
      className={`group relative p-2.5 rounded-panel border transition-all duration-[140ms] cursor-pointer flex flex-col justify-between aspect-[4/3] select-none outline-none ${
        isProblem ? "opacity-60" : ""
      } ${
        isSelected
          ? "border-ink bg-fog shadow-xs scale-[0.94]"
          : isFocused
          ? "border-ink bg-sheet ring-1 ring-ink scale-100"
          : "border-rule bg-sheet hover:border-slate/40 hover:bg-fog/20 scale-100"
      }`}
    >
      {/* Top Header: Circular Checkbox & Actions */}
      <div className="flex items-center justify-between w-full z-10">
        <button
          type="button"
          aria-label={isSelected ? "Deselect item" : "Select item"}
          onClick={handleCheckboxClick}
          className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center transition-all duration-[80ms] ease-out ${
            isSelected
              ? "bg-ink border-ink text-sheet opacity-100 scale-100"
              : inSelectionMode
              ? "border-slate/60 hover:border-ink opacity-100 scale-100"
              : "border-slate/40 hover:border-ink opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100 pointer-fine:opacity-0 touch:opacity-100 touch:scale-100"
          }`}
        >
          {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
        </button>

        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          {onToggleFavorite && (
            <button
              type="button"
              aria-label={isFavorite ? "Remove favorite" : "Add favorite"}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite(item);
              }}
              className="p-1 hover:bg-fog rounded text-slate"
            >
              <Star className={`w-3.5 h-3.5 ${isFavorite ? "fill-marigold text-marigold" : ""}`} />
            </button>
          )}
          <button
            type="button"
            aria-label="More options"
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu?.(e, item);
            }}
            className="p-1 hover:bg-fog rounded text-slate"
          >
            <MoreVertical className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Middle Preview / Icon Area (Opens on click in OneDrive mode) */}
      <div
        onClick={handleNameOrIconClick}
        className="flex-1 flex items-center justify-center my-1 overflow-hidden rounded cursor-pointer"
      >
        {item.isFolder ? (
          <FolderIcon className="w-10 h-10 text-slate stroke-1" />
        ) : item.mime_type?.startsWith("image/") ? (
          <OptimizedImage
            file={item}
            size="sm"
            isPriority={index < 8}
            className="w-full h-full max-h-24 object-contain rounded"
          />
        ) : (
          <FileTypeIcon mimeType={item.mime_type} isFolder={false} className="w-10 h-10 text-slate stroke-1" />
        )}
      </div>

      {/* Bottom Metadata */}
      <div onClick={handleNameOrIconClick} className="cursor-pointer">
        <p className="text-xs font-medium text-ink truncate hover:underline flex items-center justify-between gap-1">
          <span className="truncate">{item.name}</span>
          {isProblem && (
            <span
              title="Missing or damaged in Telegram"
              className="px-1 py-0.2 text-[9px] font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20 rounded shrink-0"
            >
              Missing
            </span>
          )}
        </p>
        <p className="text-[11px] text-slate tabular-nums mt-0.5">
          {item.isFolder ? "Folder" : formatBytes(item.size)}
        </p>
      </div>
    </div>
  );
});

