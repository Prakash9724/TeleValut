import React from "react";
import { Star, Check, Folder as FolderIcon, MoreVertical } from "lucide-react";
import { FileTypeIcon } from "../../features/media/FileTypeIcon";
import { favoritesStore } from "../../lib/features";
import { useItemInteractions } from "../../lib/item-interaction";
import { OptimizedImage } from "../optimized-image";

function formatFileSize(bytes) {
  if (bytes === null || bytes === undefined || bytes === 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function ItemGridCard({
  item,
  index,
  allItems,
  isSelected,
  onToggleSelect,
  onClick,
  onDoubleClick,
  onContextMenu,
  isTrashView,
}) {
  const isFolder = Boolean(item.isFolder || item.type === "folder");
  const isFav = !isTrashView && favoritesStore.isFavorite(item.id);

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
    onOpen: (it) => onDoubleClick?.(it),
    onContextMenu: (e, it) => onContextMenu?.(e, it),
  });

  const inSelectionMode = allItems.some((i) => isSelected);

  return (
    <div
      role="gridcell"
      aria-selected={isSelected}
      tabIndex={0}
      onFocus={() => setIsFocused(true)}
      onBlur={() => setIsFocused(false)}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={(e) => {
        handleRowClick(e);
        onClick?.(e, item);
      }}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      className={`group relative p-2.5 rounded-panel border transition-all cursor-pointer flex flex-col justify-between aspect-[4/3] select-none outline-none ${
        isSelected
          ? "border-ink bg-fog shadow-xs"
          : isFocused
          ? "border-ink bg-sheet ring-1 ring-ink"
          : "border-rule bg-sheet hover:border-slate/40 hover:bg-fog/20"
      }`}
    >
      {/* Top action row: Circular Checkbox, Star, More Menu */}
      <div className="flex items-start justify-between z-10 w-full">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={isSelected ? "Deselect item" : "Select item"}
            onClick={(e) => {
              handleCheckboxClick(e);
              onToggleSelect?.(item.id);
            }}
            className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center transition-all ${
              isSelected
                ? "bg-ink border-ink text-sheet opacity-100"
                : inSelectionMode
                ? "border-slate/60 hover:border-ink opacity-100"
                : "border-slate/40 hover:border-ink opacity-0 group-hover:opacity-100 pointer-fine:opacity-0 touch:opacity-100"
            }`}
          >
            {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
          </button>

          {!isTrashView && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                favoritesStore.toggle(item);
              }}
              className={`p-0.5 transition-colors ${
                isFav
                  ? "text-marigold fill-marigold opacity-100"
                  : "text-slate/40 hover:text-marigold opacity-0 group-hover:opacity-100"
              }`}
              title={isFav ? "Remove favorite" : "Add to favorites"}
            >
              <Star className={`w-3.5 h-3.5 ${isFav ? "fill-marigold" : ""}`} />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu?.(e, item);
          }}
          className="p-1 hover:bg-fog rounded text-slate hover:text-ink opacity-0 group-hover:opacity-100 transition-opacity"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Center preview or icon (OneDrive style single click open) */}
      <div
        onClick={handleNameOrIconClick}
        className="flex-1 flex items-center justify-center my-1 overflow-hidden rounded cursor-pointer"
      >
        {isFolder ? (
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

      {/* Bottom text */}
      <div onClick={handleNameOrIconClick} className="cursor-pointer">
        <p className="text-xs font-medium text-ink truncate hover:underline" title={item.name}>
          {item.name}
        </p>
        <p className="text-[11px] text-slate tabular-nums mt-0.5">
          {isFolder ? "Folder" : formatFileSize(item.size)}
        </p>
      </div>
    </div>
  );
}

export function ItemGrid({
  items = [],
  selectedIds = new Set(),
  onToggleSelect,
  onClick,
  onItemDoubleClick,
  onContextMenu,
  isTrashView = false,
}) {
  return (
    <div className="p-4 sm:p-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3">
      {items.map((item, index) => (
        <ItemGridCard
          key={item.id}
          item={item}
          index={index}
          allItems={items}
          isSelected={selectedIds.has(item.id)}
          onToggleSelect={onToggleSelect}
          onClick={onClick}
          onDoubleClick={onItemDoubleClick}
          onContextMenu={onContextMenu}
          isTrashView={isTrashView}
        />
      ))}
    </div>
  );
}
