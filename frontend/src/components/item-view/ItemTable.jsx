import React from "react";
import { Star, Check, Folder as FolderIcon, MoreVertical } from "lucide-react";
import { FileTypeIcon } from "../../features/media/FileTypeIcon";
import { favoritesStore } from "../../lib/features";
import { preferencesStore } from "../../lib/preferences";
import { useItemInteractions } from "../../lib/item-interaction";
import { OptimizedImage } from "../optimized-image";

function formatFileSize(bytes) {
  if (bytes === null || bytes === undefined || bytes === 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(dateStr) {
  if (!dateStr) return "—";
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function ItemTableRow({
  item,
  index,
  allItems,
  isSelected,
  isTrashView,
  showLocation,
  isRenaming,
  renameValue,
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  onToggleSelect,
  onItemClick,
  onItemDoubleClick,
  onContextMenu,
}) {
  const isFav = !isTrashView && favoritesStore.isFavorite(item.id);
  const isFolder = Boolean(item.isFolder || item.type === "folder");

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
    onOpen: (it) => {
      onItemDoubleClick?.(it);
    },
    onContextMenu: (e, it) => {
      onContextMenu?.(e, it);
    },
  });

  const inSelectionMode = allItems.some((i) => isSelected);

  return (
    <div
      role="row"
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
        onItemClick?.(e, item, index);
      }}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      className={`h-10 grid grid-cols-12 px-4 sm:px-6 items-center text-xs select-none transition-colors cursor-pointer outline-none group ${
        isSelected
          ? "bg-fog/80 text-ink font-medium"
          : isFocused
          ? "bg-fog/40 ring-1 ring-inset ring-ink text-ink"
          : "hover:bg-fog/40 text-ink"
      }`}
    >
      {/* Checkbox + Icon + Star + Name */}
      <div className="col-span-6 sm:col-span-6 flex items-center gap-2.5 min-w-0 pr-2">
        {/* Circular Checkbox */}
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
            className={`p-0.5 transition-colors shrink-0 ${
              isFav
                ? "text-marigold fill-marigold opacity-100"
                : "text-slate/40 hover:text-marigold opacity-0 group-hover:opacity-100"
            }`}
            title={isFav ? "Remove favorite" : "Add to favorites"}
          >
            <Star className={`w-3.5 h-3.5 ${isFav ? "fill-marigold" : ""}`} />
          </button>
        )}

        <div
          onClick={handleNameOrIconClick}
          className="flex items-center gap-2 min-w-0 flex-1 py-1 cursor-pointer"
        >
          {isFolder ? (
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
            <FileTypeIcon
              mimeType={item.mime_type}
              fileName={item.name}
              size={16}
              className="shrink-0"
            />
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
            <span className="truncate hover:underline text-ink" title={item.name}>
              {item.name}
            </span>
          )}
        </div>
      </div>

      {/* Location or Date / Retention Column */}
      {showLocation ? (
        <div className="col-span-3 sm:col-span-3 text-slate text-xs truncate">
          {item.folder_path || "Home"}
        </div>
      ) : isTrashView ? (
        <div className="col-span-3 sm:col-span-3 text-xs tabular-nums truncate">
          {item.days_remaining <= 3 ? (
            <span className="text-fault font-medium">
              {item.days_remaining} day{item.days_remaining === 1 ? "" : "s"} left
            </span>
          ) : (
            <span className="text-slate">
              {item.days_remaining} days left
            </span>
          )}
        </div>
      ) : (
        <div className="col-span-3 sm:col-span-3 text-slate tabular-nums truncate">
          {formatDate(item.updated_at || item.created_at)}
        </div>
      )}

      {/* Size Column */}
      <div className="col-span-2 sm:col-span-2 text-right text-slate tabular-nums truncate">
        {isFolder ? "—" : formatFileSize(item.size)}
      </div>

      {/* Context Menu Action */}
      <div className="col-span-1 text-right">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onContextMenu?.(e, item);
          }}
          className="p-1 hover:bg-fog rounded text-slate hover:text-ink opacity-0 group-hover:opacity-100"
          title="More actions"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * ItemTable: Reusable Dense List with OneDrive-style Click Rules
 */
export function ItemTable({
  items = [],
  selectedIds = new Set(),
  onToggleSelect,
  onSelectAll,
  onItemClick,
  onItemDoubleClick,
  onContextMenu,
  isTrashView = false,
  renamingItemId = null,
  renameValue = "",
  onRenameChange,
  onRenameSubmit,
  onRenameCancel,
  showLocation = false,
  highlightQuery = "",
  sortField = "name",
  sortDirection = "asc",
  onSort,
}) {
  const allSelected = items.length > 0 && items.every((i) => selectedIds.has(i.id));

  return (
    <div className="w-full flex flex-col bg-sheet border-t border-rule">
      {/* Sticky Table Header */}
      <div className="sticky top-0 bg-sheet/95 backdrop-blur z-10 border-b border-rule grid grid-cols-12 px-4 sm:px-6 h-9 items-center text-xs font-medium text-slate select-none">
        {/* Checkbox + Name Header */}
        <div className="col-span-6 sm:col-span-6 flex items-center gap-3">
          <button
            type="button"
            onClick={onSelectAll}
            className={`w-4 h-4 rounded-full border shrink-0 flex items-center justify-center transition-all ${
              allSelected
                ? "bg-ink border-ink text-sheet"
                : "border-slate/40 hover:border-ink"
            }`}
            title={allSelected ? "Deselect all" : "Select all"}
          >
            {allSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
          </button>
          <button
            type="button"
            onClick={() => onSort?.("name")}
            className="hover:text-ink flex items-center gap-1 font-semibold text-left truncate"
          >
            <span>Name</span>
            {sortField === "name" && (
              <span className="text-[10px]">{sortDirection === "asc" ? "▲" : "▼"}</span>
            )}
          </button>
        </div>

        {/* Location or Modified Header */}
        {showLocation ? (
          <div className="col-span-3 sm:col-span-3 text-left truncate">Location</div>
        ) : isTrashView ? (
          <div
            onClick={() => onSort?.("days_remaining")}
            className="col-span-3 sm:col-span-3 text-left truncate cursor-pointer hover:text-ink font-semibold"
          >
            <span>Retention</span>
            {sortField === "days_remaining" && (
              <span className="text-[10px] ml-1">{sortDirection === "asc" ? "▲" : "▼"}</span>
            )}
          </div>
        ) : (
          <div
            onClick={() => onSort?.("date")}
            className="col-span-3 sm:col-span-3 text-left truncate cursor-pointer hover:text-ink font-semibold"
          >
            <span>Modified</span>
            {sortField === "date" && (
              <span className="text-[10px] ml-1">{sortDirection === "asc" ? "▲" : "▼"}</span>
            )}
          </div>
        )}

        {/* Size Header */}
        <div
          onClick={() => onSort?.("size")}
          className="col-span-2 sm:col-span-2 text-right truncate cursor-pointer hover:text-ink font-semibold"
        >
          <span>Size</span>
          {sortField === "size" && (
            <span className="text-[10px] ml-1">{sortDirection === "asc" ? "▲" : "▼"}</span>
          )}
        </div>

        {/* Actions header space */}
        <div className="col-span-1 text-right" />
      </div>

      {/* Rows */}
      <div className="divide-y divide-rule/60">
        {items.map((item, index) => (
          <ItemTableRow
            key={item.id}
            item={item}
            index={index}
            allItems={items}
            isSelected={selectedIds.has(item.id)}
            isTrashView={isTrashView}
            showLocation={showLocation}
            isRenaming={renamingItemId === item.id}
            renameValue={renameValue}
            onRenameChange={onRenameChange}
            onRenameSubmit={onRenameSubmit}
            onRenameCancel={onRenameCancel}
            onToggleSelect={onToggleSelect}
            onItemClick={onItemClick}
            onItemDoubleClick={onItemDoubleClick}
            onContextMenu={onContextMenu}
          />
        ))}
      </div>
    </div>
  );
}
