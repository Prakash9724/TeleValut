import React, { memo, useRef, useState, useCallback } from "react";
import {
  Folder as FolderIcon,
  Check,
  MoreVertical,
  Star,
} from "lucide-react";
import { useIsItemSelected, selectionStore } from "../lib/selection-store";
import { useItemInteractions } from "../lib/item-interaction";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { OptimizedImage } from "./optimized-image";
import { formatBytes, formatDateWithPref } from "../lib/formatters";
import { preferencesStore } from "../lib/preferences";

export const ItemRow = memo(function ItemRow({
  item,
  index,
  allItems = [],
  style,
  isDragTarget = false,
  isRenaming = false,
  renameValue = "",
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onOpen,
  onContextMenu,
  onPrefetch,
  isFavorite = false,
  onToggleFavorite,
  rowHeightClass = "h-10",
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

  // Prefetch folder listing when pointer rests for ~120 ms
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

  const handleFocus = useCallback(() => {
    setIsFocused(true);
    if (item.isFolder && onPrefetch) {
      onPrefetch(item.id);
    }
  }, [item.isFolder, item.id, onPrefetch, setIsFocused]);

  const inSelectionMode = selectionStore.getCount() > 0;
  const dateFormat = preferencesStore.get().dateFormat || "MMM D, YYYY";

  const rowStyle = shouldStagger && index < 12
    ? {
        ...style,
        animation: `rowStaggerIn 140ms cubic-bezier(0.05, 0.7, 0.1, 1) ${index * 20}ms backwards`,
      }
    : style;

  return (
    <div
      style={rowStyle}
      role="row"
      aria-selected={isSelected}
      tabIndex={0}
      onFocus={handleFocus}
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
      className={`group grid grid-cols-12 px-4 sm:px-6 items-center border-b border-rule text-xs select-none transition-colors duration-[140ms] cursor-pointer outline-none ${rowHeightClass} ${
        isProblem ? "opacity-60" : ""
      } ${
        isSelected
          ? "bg-fog/80 text-ink font-medium"
          : isFocused
          ? "bg-fog/50 text-ink ring-1 ring-inset ring-ink"
          : "hover:bg-fog/40 text-ink"
      } ${isDragTarget ? "border-2 border-marigold bg-marigold/10 transition-colors duration-[140ms]" : ""}`}
    >
      {/* Checkbox & Name Column */}
      <div className="col-span-6 sm:col-span-7 flex items-center gap-2.5 min-w-0 pr-2">
        {/* Circular Checkbox (Visible on hover, always visible in selection mode and on touch) */}
        <button
          type="button"
          aria-label={isSelected ? "Deselect item" : "Select item"}
          onClick={handleCheckboxClick}
          className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center transition-all duration-[80ms] ease-out ${
            isSelected
              ? "bg-ink border-ink text-sheet opacity-100 scale-100"
              : inSelectionMode
              ? "border-slate/60 hover:border-ink opacity-100 scale-100"
              : "border-slate/40 hover:border-ink opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100 group-focus-within:opacity-100 group-focus-within:scale-100 pointer-fine:opacity-0 touch:opacity-100 touch:scale-100"
          }`}
        >
          {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
        </button>

        {/* Icon / Thumbnail + Name (Opens on single click in OneDrive mode) */}
        <div
          onClick={handleNameOrIconClick}
          className="flex items-center gap-2 min-w-0 flex-1 py-1 cursor-pointer"
        >
          {item.isFolder ? (
            <FolderIcon className="w-4 h-4 text-slate shrink-0" />
          ) : item.mime_type?.startsWith("image/") ? (
            <div className="w-5 h-5 rounded overflow-hidden shrink-0 border border-rule/50">
              <OptimizedImage
                file={item}
                size="tiny"
                isPriority={index < 8}
                aspectRatioOverride="1/1"
                className="w-full h-full object-cover"
              />
            </div>
          ) : (
            <FileTypeIcon mimeType={item.mime_type} isFolder={false} className="w-4 h-4 text-slate shrink-0" />
          )}

          {isRenaming ? (
            <input
              type="text"
              autoFocus
              value={renameValue}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => onRenameChange?.(e.target.value)}
              onBlur={() => onRenameSubmit?.(item)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") onRenameSubmit?.(item);
                if (e.key === "Escape") onRenameCancel?.();
              }}
              className="h-6 px-1.5 bg-sheet border border-ink rounded-input text-xs text-ink focus:outline-none w-full max-w-sm"
            />
          ) : (
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="truncate hover:underline text-ink">{item.name}</span>
              {isProblem && (
                <span
                  title="Missing or damaged in Telegram. Click to open File Health."
                  onClick={(e) => {
                    e.stopPropagation();
                    window.location.href = "/settings/backup";
                  }}
                  className="px-1.5 py-0.2 text-[10px] font-semibold bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20 rounded shrink-0 cursor-pointer hover:bg-red-500/20"
                >
                  Missing in Telegram
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Date Column */}
      <div className="col-span-3 sm:col-span-3 text-slate tabular-nums truncate text-[11px]">
        {item.taken_at
          ? formatDateWithPref(item.taken_at, dateFormat)
          : formatDateWithPref(item.created_at, dateFormat)}
      </div>

      {/* Size & Action Column */}
      <div className="col-span-3 sm:col-span-2 flex items-center justify-end gap-1.5 text-slate text-[11px]">
        <span className="tabular-nums truncate mr-1">
          {item.isFolder ? "Folder" : formatBytes(item.size)}
        </span>

        {onToggleFavorite && (
          <button
            type="button"
            aria-label={isFavorite ? "Remove favorite" : "Add favorite"}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(item);
            }}
            className={`p-1 hover:text-marigold rounded ${
              isFavorite ? "text-marigold opacity-100" : "opacity-0 group-hover:opacity-100"
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${isFavorite ? "fill-marigold" : ""}`} />
          </button>
        )}

        <button
          type="button"
          aria-label="More options"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu?.(e, item);
          }}
          className="p-1 hover:text-ink hover:bg-fog rounded opacity-0 group-hover:opacity-100 focus:opacity-100"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

