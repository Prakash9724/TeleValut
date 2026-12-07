import React, { useEffect, useRef } from "react";
import { Folder, Download, Edit2, FolderInput, Trash2, Info, Eye, Star, Share2, Link2, FolderOpen } from "lucide-react";
import { m, motionEasings } from "../lib/motion";

export function ContextMenu({
  position,
  onClose,
  onOpen,
  onPreview,
  onDownload,
  onFavorite,
  onShare,
  onCopyLink,
  onShowInFolder,
  onRename,
  onMove,
  onDetails,
  onDelete,
  isFolder = false,
  isFavorite = false,
  isOffline = false,
}) {
  const menuRef = useRef(null);

  useEffect(() => {
    if (!position) return;

    const handleClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        onClose();
      }
    };

    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [position, onClose]);

  if (!position) return null;

  // Prevent overflowing viewport
  const style = {
    top: Math.min(position.y, window.innerHeight - 300),
    left: Math.min(position.x, window.innerWidth - 200),
  };

  return (
    <m.div
      ref={menuRef}
      style={{ ...style, transformOrigin: "top left" }}
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96 }}
      transition={{
        duration: 0.12,
        exit: { duration: 0.08 },
        ease: motionEasings.enter,
      }}
      className="fixed z-50 w-48 bg-sheet border border-rule rounded-panel shadow-xl py-1 text-xs text-ink"
    >
      {isFolder ? (
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpen?.();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left font-medium"
        >
          <Folder className="w-3.5 h-3.5 text-slate" />
          <span>Open folder</span>
        </button>
      ) : (
        <>
          <button
            type="button"
            onClick={() => {
              onClose();
              onPreview?.();
            }}
            className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left font-medium"
          >
            <Eye className="w-3.5 h-3.5 text-slate" />
            <span>Preview</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onDownload?.();
            }}
            className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left"
          >
            <Download className="w-3.5 h-3.5 text-slate" />
            <span>Download</span>
          </button>
        </>
      )}

      <button
        type="button"
        onClick={() => {
          onClose();
          onFavorite?.();
        }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left"
      >
        <Star className={`w-3.5 h-3.5 ${isFavorite ? "text-marigold fill-marigold" : "text-slate"}`} />
        <span>{isFavorite ? "Remove favorite" : "Add to favorites"}</span>
      </button>

      <button
        type="button"
        disabled={isOffline}
        onClick={() => {
          onClose();
          onShare?.();
        }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left disabled:opacity-40"
      >
        <Share2 className="w-3.5 h-3.5 text-slate" />
        <span>Share...</span>
      </button>

      {onCopyLink && (
        <button
          type="button"
          disabled={isOffline}
          onClick={() => {
            onClose();
            onCopyLink?.();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left disabled:opacity-40"
        >
          <Link2 className="w-3.5 h-3.5 text-slate" />
          <span>Copy link</span>
        </button>
      )}

      {onShowInFolder && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onShowInFolder?.();
          }}
          className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left"
        >
          <FolderOpen className="w-3.5 h-3.5 text-slate" />
          <span>Show in folder</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          onClose();
          onRename?.();
        }}
        className="w-full flex items-center justify-between px-3 py-1.5 hover:bg-fog text-left"
      >
        <div className="flex items-center gap-2.5">
          <Edit2 className="w-3.5 h-3.5 text-slate" />
          <span>Rename</span>
        </div>
        <kbd className="text-[10px] text-slate font-mono">F2</kbd>
      </button>

      <button
        type="button"
        onClick={() => {
          onClose();
          onMove?.();
        }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left"
      >
        <FolderInput className="w-3.5 h-3.5 text-slate" />
        <span>Move to...</span>
      </button>

      <button
        type="button"
        onClick={() => {
          onClose();
          onDetails?.();
        }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fog text-left"
      >
        <Info className="w-3.5 h-3.5 text-slate" />
        <span>Details</span>
      </button>

      <div className="my-1 border-t border-rule" />

      <button
        type="button"
        onClick={() => {
          onClose();
          onDelete?.();
        }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 hover:bg-fault/10 text-fault text-left"
      >
        <Trash2 className="w-3.5 h-3.5 text-fault" />
        <span>Delete</span>
      </button>
    </m.div>
  );
}

