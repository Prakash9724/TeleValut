import React from "react";
import { Star, CheckSquare, Square, Folder as FolderIcon, MoreVertical } from "lucide-react";
import { FileTypeIcon } from "../../features/media/FileTypeIcon";
import { favoritesStore } from "../../lib/features";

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

/**
 * ItemTable: Reusable Dense List (40px row height, sticky headers)
 * Used across Drive, Search, Recent, Favorites, and Trash.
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

  const handleStarToggle = (e, item) => {
    e.stopPropagation();
    favoritesStore.toggle(item);
  };

  return (
    <div className="w-full flex flex-col bg-sheet border-t border-rule">
      {/* Sticky Table Header */}
      <div className="sticky top-0 bg-sheet/95 backdrop-blur z-10 border-b border-rule grid grid-cols-12 px-4 sm:px-6 h-9 items-center text-xs font-medium text-slate select-none">
        {/* Checkbox + Name Header */}
        <div className="col-span-6 sm:col-span-6 flex items-center gap-3">
          <button
            type="button"
            onClick={onSelectAll}
            className="p-0.5 text-slate hover:text-ink shrink-0"
            title={allSelected ? "Deselect all" : "Select all"}
          >
            {allSelected ? (
              <CheckSquare className="w-3.5 h-3.5 text-ink" />
            ) : (
              <Square className="w-3.5 h-3.5" />
            )}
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
          className="col-span-2 sm:col-span-2 text-right truncate cursor-pointer hover:text-ink font-semibold tabular-nums"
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
        {items.map((item, index) => {
          const isSelected = selectedIds.has(item.id);
          const isFav = !isTrashView && favoritesStore.isFavorite(item.id);
          const isRenaming = renamingItemId === item.id;
          const isFolder = Boolean(item.isFolder || item.type === "folder");

          return (
            <div
              key={item.id}
              onClick={(e) => onItemClick?.(e, item, index)}
              onDoubleClick={() => onItemDoubleClick?.(item)}
              onContextMenu={(e) => onContextMenu?.(e, item)}
              className={`h-10 grid grid-cols-12 px-4 sm:px-6 items-center text-xs cursor-pointer select-none transition-colors ${
                isSelected ? "bg-fog/80 text-ink font-medium" : "hover:bg-fog/40 text-ink"
              }`}
            >
              {/* Checkbox + Icon + Star + Name */}
              <div className="col-span-6 sm:col-span-6 flex items-center gap-2.5 min-w-0 pr-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSelect?.(item.id);
                  }}
                  className="p-0.5 text-slate hover:text-ink shrink-0"
                >
                  {isSelected ? (
                    <CheckSquare className="w-3.5 h-3.5 text-ink" />
                  ) : (
                    <Square className="w-3.5 h-3.5" />
                  )}
                </button>

                {!isTrashView && (
                  <button
                    type="button"
                    onClick={(e) => handleStarToggle(e, item)}
                    className={`p-0.5 transition-colors shrink-0 ${
                      isFav
                        ? "text-marigold fill-marigold"
                        : "text-slate/40 hover:text-marigold opacity-0 group-hover:opacity-100"
                    }`}
                    title={isFav ? "Remove favorite" : "Add to favorites"}
                  >
                    <Star className={`w-3.5 h-3.5 ${isFav ? "fill-marigold" : ""}`} />
                  </button>
                )}

                {isFolder ? (
                  <FolderIcon className="w-4 h-4 text-slate shrink-0" />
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
                    onChange={(e) => onRenameChange?.(e.target.value)}
                    onBlur={() => onRenameSubmit?.(item)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") onRenameSubmit?.(item);
                      if (e.key === "Escape") onRenameCancel?.();
                    }}
                    className="h-6 px-1.5 bg-sheet border border-ink rounded-input text-xs text-ink focus:outline-none w-full max-w-sm"
                  />
                ) : (
                  <span className="truncate" title={item.name}>
                    {item.name}
                  </span>
                )}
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
                  className="p-1 hover:bg-fog rounded text-slate hover:text-ink"
                  title="More actions"
                >
                  <MoreVertical className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

