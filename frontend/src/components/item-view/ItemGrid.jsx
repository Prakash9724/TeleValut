import React from "react";
import { Star, CheckSquare, Square, Folder as FolderIcon, MoreVertical } from "lucide-react";
import { FileTypeIcon } from "../../features/media/FileTypeIcon";
import { useThumbnail } from "../../features/media/useThumbnail";
import { favoritesStore } from "../../lib/features";

function formatFileSize(bytes) {
  if (bytes === null || bytes === undefined || bytes === 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * ItemGridCard: Individual tile in the Grid View
 */
function ItemGridCard({
  item,
  isSelected,
  onToggleSelect,
  onClick,
  onDoubleClick,
  onContextMenu,
  isTrashView,
}) {
  const isFolder = Boolean(item.isFolder || item.type === "folder");
  const isFav = !isTrashView && favoritesStore.isFavorite(item.id);
  const { blobUrl } = useThumbnail(item, { enabled: !isFolder });

  const handleStarToggle = (e) => {
    e.stopPropagation();
    favoritesStore.toggle(item);
  };

  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={`group relative p-3 rounded-panel border transition-all cursor-pointer flex flex-col justify-between aspect-[4/3] select-none ${
        isSelected
          ? "border-ink bg-fog shadow-xs"
          : "border-rule bg-sheet hover:border-slate/40 hover:bg-fog/20"
      }`}
    >
      {/* Top action row: Checkbox, Star, More Menu */}
      <div className="flex items-start justify-between z-10">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(item.id);
            }}
            className={`p-0.5 rounded transition-opacity ${
              isSelected ? "opacity-100 text-ink" : "opacity-0 group-hover:opacity-100 text-slate"
            }`}
          >
            {isSelected ? (
              <CheckSquare className="w-4 h-4 text-ink" />
            ) : (
              <Square className="w-4 h-4" />
            )}
          </button>

          {!isTrashView && (
            <button
              type="button"
              onClick={handleStarToggle}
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
            onContextMenu(e, item);
          }}
          className="p-1 hover:bg-fog rounded text-slate hover:text-ink opacity-0 group-hover:opacity-100 transition-opacity"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Center preview or icon */}
      <div className="flex-1 flex items-center justify-center my-1 overflow-hidden rounded">
        {blobUrl ? (
          <img
            src={blobUrl}
            alt={item.name}
            className="w-full h-full object-cover rounded-[2px]"
            loading="lazy"
          />
        ) : isFolder ? (
          <FolderIcon className="w-10 h-10 text-slate stroke-1" />
        ) : (
          <FileTypeIcon mimeType={item.mime_type} fileName={item.name} size={36} />
        )}
      </div>

      {/* Bottom label and meta */}
      <div className="mt-1">
        <p className="text-xs font-medium text-ink truncate" title={item.name}>
          {item.name}
        </p>
        <p className="text-[11px] text-slate tabular-nums mt-0.5">
          {isTrashView ? (
            item.days_remaining <= 3 ? (
              <span className="text-fault font-medium">{item.days_remaining}d left</span>
            ) : (
              <span>{item.days_remaining} days left</span>
            )
          ) : isFolder ? (
            "Folder"
          ) : (
            formatFileSize(item.size)
          )}
        </p>
      </div>
    </div>
  );
}

/**
 * ItemGrid: Reusable Grid Layout
 */
export function ItemGrid({
  items = [],
  selectedIds = new Set(),
  onToggleSelect,
  onItemClick,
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
          isSelected={selectedIds.has(item.id)}
          onToggleSelect={onToggleSelect}
          onClick={(e) => onItemClick?.(e, item, index)}
          onDoubleClick={() => onItemDoubleClick?.(item)}
          onContextMenu={(e) => onContextMenu?.(e, item)}
          isTrashView={isTrashView}
        />
      ))}
    </div>
  );
}

