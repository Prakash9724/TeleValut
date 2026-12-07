import React, { useCallback, useEffect, useRef, useState, Suspense, lazy } from "react";
import { useSearchParams, Link } from "react-router-dom";
import {
  X,
  ChevronLeft,
  ChevronRight,
  Download,
  Share2,
  Star,
  Trash2,
  Info,
  ZoomIn,
  ZoomOut,
  RotateCw,
  Maximize2,
  Volume2,
  VolumeX,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  AlertCircle,
  RefreshCw,
  FolderInput,
  Shuffle,
  Repeat,
  Subtitles,
  Lock,
  Unlock,
  Clock,
  ExternalLink,
} from "lucide-react";
import { authApi, driveApi, getDownloadUrl, getToken } from "../../lib/api";
import { useThumbnail, preloadThumbnail } from "../media/useThumbnail";
import { FileTypeIcon, getFileCategory } from "../media/FileTypeIcon";
import { DetailsPanel } from "../../components/details-panel";
import { ShareDialog } from "../../components/share-dialog";
import { MoveDialog } from "../../components/move-dialog";
import { ErrorBoundary } from "../../components/error-boundary";
import { perf } from "../../lib/perf";
import { favoritesStore } from "../../lib/features";
import { m, AnimatePresence, motionSpring, motionEasings } from "../../lib/motion";

const PdfViewer = lazy(() => import("./PdfViewer"));
const TextViewer = lazy(() => import("./TextViewer"));
const ArchiveViewer = lazy(() => import("./ArchiveViewer"));
const OfficeViewer = lazy(() => import("./OfficeViewer"));

/**
 * Format helper for bytes
 */
function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Format helper for dates
 */
function formatDate(dateStr) {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return dateStr;
  }
}

/**
 * PreviewOverlay Component
 * Driven by ?preview=<fileId> search parameter.
 */
export function PreviewOverlay({
  items = [],
  readOnly = false,
  onItemDeleted,
  onItemUpdated,
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const previewId = searchParams.get("preview");

  const [activeItem, setActiveItem] = useState(null);
  const [mediaInfo, setMediaInfo] = useState(null);
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState(null);
  const [showDetails, setShowDetails] = useState(false);
  const [showShareDialog, setShowShareDialog] = useState(false);
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [barsVisible, setBarsVisible] = useState(true);
  const [isFav, setIsFav] = useState(false);

  // Slideshow state for photos
  const [isSlideshow, setIsSlideshow] = useState(false);
  const [slideshowIntervalSec, setSlideshowIntervalSec] = useState(5);
  const [slideshowLoop, setSlideshowLoop] = useState(true);
  const [slideshowShuffle, setSlideshowShuffle] = useState(false);

  // External image zoom triggers (+ / - keyboard)
  const [externalZoomDelta, setExternalZoomDelta] = useState(null);

  useEffect(() => {
    if (activeItem) {
      setIsFav(Boolean(activeItem.is_favorite) || favoritesStore.isFavorite(activeItem.id));
    }
  }, [activeItem]);

  useEffect(() => {
    if (!activeItem?.id || !showDetails) {
      setMediaInfo(null);
      return;
    }
    const ctrl = new AbortController();
    driveApi
      .getMediaInfo(activeItem.id, { signal: ctrl.signal })
      .then((res) => setMediaInfo(res))
      .catch(() => setMediaInfo(null));
    return () => ctrl.abort();
  }, [activeItem?.id, showDetails]);

  const handleToggleFavorite = useCallback(() => {
    if (!activeItem) return;
    favoritesStore.toggle(activeItem);
    setIsFav((v) => !v);
  }, [activeItem]);

  // Store trigger element to restore focus on close
  const triggerElementRef = useRef(null);
  const overlayRef = useRef(null);

  // Track position in list
  const currentIndex = items.findIndex((it) => it.id === previewId);
  const hasPrevious = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < items.length - 1;

  const prevIndexRef = useRef(currentIndex);
  const [slideDirection, setSlideDirection] = useState(1);
  useEffect(() => {
    if (currentIndex !== prevIndexRef.current) {
      setSlideDirection(currentIndex > prevIndexRef.current ? 1 : -1);
      prevIndexRef.current = currentIndex;
    }
  }, [currentIndex]);

  // Close handler
  const handleClose = useCallback(() => {
    const newParams = new URLSearchParams(searchParams);
    newParams.delete("preview");
    setSearchParams(newParams, { replace: true });

    if (triggerElementRef.current && typeof triggerElementRef.current.focus === "function") {
      triggerElementRef.current.focus();
    }
  }, [searchParams, setSearchParams]);

  // Navigate to item
  const navigateTo = useCallback(
    (index) => {
      if (index >= 0 && index < items.length) {
        const target = items[index];
        const newParams = new URLSearchParams(searchParams);
        newParams.set("preview", target.id);
        setSearchParams(newParams, { replace: true });
      }
    },
    [items, searchParams, setSearchParams]
  );

  // Remember trigger element when preview opens
  useEffect(() => {
    if (previewId) {
      if (!triggerElementRef.current) {
        triggerElementRef.current = document.activeElement;
      }
      // Focus overlay to trap keyboard
      overlayRef.current?.focus();
    } else {
      triggerElementRef.current = null;
      setActiveItem(null);
    }
  }, [previewId]);

  // Load item metadata if not already available in items array
  useEffect(() => {
    if (!previewId) return;

    const found = items.find((it) => it.id === previewId);
    if (found) {
      setActiveItem(found);
      setIsLoadingMeta(false);
      setMetaError(null);
    } else {
      // Fetch from API
      setIsLoadingMeta(true);
      setMetaError(null);
      const token = authApi.getToken();
      fetch(`/api/files/${previewId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
        .then((res) => {
          if (!res.ok) throw new Error("Item not found or removed");
          return res.json();
        })
        .then((data) => {
          setActiveItem(data);
          setIsLoadingMeta(false);
        })
        .catch((err) => {
          setMetaError(err.message || "Failed to load item");
          setIsLoadingMeta(false);
        });
    }
  }, [previewId, items]);

  // Preload neighbouring items with preview size
  useEffect(() => {
    if (currentIndex >= 0) {
      if (currentIndex > 0) {
        preloadThumbnail(items[currentIndex - 1].id, "preview");
      }
      if (currentIndex < items.length - 1) {
        preloadThumbnail(items[currentIndex + 1].id, "preview");
      }
    }
  }, [currentIndex, items]);

  // Slideshow timer for photos
  useEffect(() => {
    if (!previewId || !isSlideshow || items.length <= 1) return;
    const cat = getFileCategory(activeItem?.mime_type, activeItem?.name);
    if (cat !== "image") return;
    const timer = setInterval(() => {
      if (slideshowShuffle) {
        const nextIdx = Math.floor(Math.random() * items.length);
        navigateTo(nextIdx);
      } else if (hasNext) {
        navigateTo(currentIndex + 1);
      } else if (slideshowLoop) {
        navigateTo(0);
      } else {
        setIsSlideshow(false);
      }
    }, slideshowIntervalSec * 1000);
    return () => clearInterval(timer);
  }, [
    previewId,
    isSlideshow,
    slideshowIntervalSec,
    slideshowLoop,
    slideshowShuffle,
    hasNext,
    currentIndex,
    items.length,
    activeItem,
    navigateTo,
  ]);

  // Keyboard navigation
  useEffect(() => {
    if (!previewId) return;

    const onKeyDown = (e) => {
      // Don't intercept if user is typing in an input
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;

      if (e.key === "Escape") {
        e.preventDefault();
        setIsSlideshow(false);
        handleClose();
      } else if (e.key === "ArrowLeft" && hasPrevious) {
        e.preventDefault();
        navigateTo(currentIndex - 1);
      } else if (e.key === "ArrowRight" && hasNext) {
        e.preventDefault();
        navigateTo(currentIndex + 1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setExternalZoomDelta({ delta: 0.35, seq: Date.now() });
      } else if (e.key === "-") {
        e.preventDefault();
        setExternalZoomDelta({ delta: -0.35, seq: Date.now() });
      } else if (e.key === " " && getFileCategory(activeItem?.mime_type, activeItem?.name) === "image") {
        e.preventDefault();
        setIsSlideshow((s) => !s);
      } else if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        setShowDetails((prev) => !prev);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        handleToggleFavorite();
      } else if (e.key === "Delete") {
        e.preventDefault();
        handleDelete();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewId, hasPrevious, hasNext, currentIndex, navigateTo, handleClose, activeItem]);

  // Touch swipe horizontal (neighbour) & vertical down-to-close with velocity
  const touchStartRef = useRef(null);
  const handleTouchStart = (e) => {
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      ts: performance.now(),
    };
  };
  const handleTouchEnd = (e) => {
    if (!touchStartRef.current) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    const dt = Math.max(1, performance.now() - touchStartRef.current.ts);
    const vy = dy / dt;
    touchStartRef.current = null;

    if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4 && (vy > 0.35 || dy > 160)) {
      handleClose();
      return;
    }
    if (dx > 50 && Math.abs(dx) > Math.abs(dy) && hasPrevious) {
      navigateTo(currentIndex - 1);
    } else if (dx < -50 && Math.abs(dx) > Math.abs(dy) && hasNext) {
      navigateTo(currentIndex + 1);
    }
  };

  // Actions
  const handleDownload = () => {
    if (!activeItem) return;
    const token = authApi.getToken();
    const url = `/api/files/${activeItem.id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`;
    const a = document.createElement("a");
    a.href = url;
    a.download = activeItem.name;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleShare = () => {
    if (!activeItem) return;
    const shareUrl = `${window.location.origin}/drive?preview=${activeItem.id}`;
    navigator.clipboard.writeText(shareUrl);
    alert("Share link copied to clipboard");
  };

  const handleDelete = async () => {
    if (!activeItem || readOnly) return;
    if (confirm(`Move "${activeItem.name}" to Trash?`)) {
      try {
        await driveApi.deleteFile(activeItem.id);
        onItemDeleted?.(activeItem.id);
        if (hasNext) {
          navigateTo(currentIndex + 1);
        } else if (hasPrevious) {
          navigateTo(currentIndex - 1);
        } else {
          handleClose();
        }
      } catch (err) {
        alert("Failed to delete item: " + err.message);
      }
    }
  };

  if (!previewId) return null;

  return (
    <m.div
      ref={overlayRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${activeItem?.name || "file"}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: motionEasings.standard }}
      className="fixed inset-0 z-50 bg-ink/90 backdrop-blur-sm flex flex-col select-none focus:outline-none"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      {/* Top Bar (hides on tap during fullscreen viewing) */}
      <header
        className={`h-12 bg-sheet/95 border-b border-rule flex items-center justify-between px-4 text-ink shrink-0 z-10 transition-opacity duration-150 ${
          barsVisible || showDetails ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <div className="flex items-center gap-3 min-w-0 mr-4">
          <FileTypeIcon mimeType={activeItem?.mime_type} fileName={activeItem?.name} size={18} />
          <h2 className="text-sm font-medium truncate max-w-xs sm:max-w-md md:max-w-lg">
            {activeItem?.name || "Loading..."}
          </h2>
        </div>

        {/* Action icons */}
        <div className="flex items-center gap-1 shrink-0">
          {getFileCategory(activeItem?.mime_type, activeItem?.name) === "image" && (
            <div className="hidden sm:flex items-center gap-1 mr-1 bg-fog border border-rule rounded-btn px-1.5 py-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setIsSlideshow((s) => !s)}
                className="flex items-center gap-1 px-1 py-0.5 rounded hover:bg-sheet"
                title="Slideshow (Space)"
              >
                {isSlideshow ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                <span>Slideshow</span>
              </button>
              {isSlideshow && (
                <>
                  <select
                    aria-label="Slideshow interval"
                    value={slideshowIntervalSec}
                    onChange={(e) => setSlideshowIntervalSec(Number(e.target.value))}
                    className="bg-transparent outline-none"
                  >
                    <option value={3}>3s</option>
                    <option value={5}>5s</option>
                    <option value={10}>10s</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setSlideshowLoop((l) => !l)}
                    className={`p-0.5 rounded ${slideshowLoop ? "text-ink font-semibold" : "text-slate"}`}
                    title="Loop slideshow"
                  >
                    <Repeat className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlideshowShuffle((sh) => !sh)}
                    className={`p-0.5 rounded ${slideshowShuffle ? "text-ink font-semibold" : "text-slate"}`}
                    title="Shuffle slideshow"
                  >
                    <Shuffle className="w-3 h-3" />
                  </button>
                </>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={handleDownload}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Download"
            aria-label="Download file"
          >
            <Download className="w-4 h-4" />
          </button>
          <a
            href={activeItem ? getDownloadUrl(activeItem.id) : "#"}
            target="_blank"
            rel="noopener noreferrer"
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors hidden sm:inline-flex"
            title="Open in new tab"
            aria-label="Open in new tab"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
          <button
            type="button"
            onClick={() => setShowShareDialog(true)}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Share link"
            aria-label="Share file"
          >
            <Share2 className="w-4 h-4" />
          </button>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setShowMoveDialog(true)}
              className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
              title="Move to folder"
              aria-label="Move to folder"
            >
              <FolderInput className="w-4 h-4" />
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              onClick={handleDelete}
              className="p-1.5 rounded hover:bg-fog text-slate hover:text-fault transition-colors"
              title="Delete item (Del)"
              aria-label="Delete item"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleFavorite}
            className={`p-1.5 rounded hover:bg-fog transition-colors ${
              isFav ? "text-marigold" : "text-slate hover:text-ink"
            }`}
            title="Favourite (F)"
            aria-label="Favorite item"
          >
            <Star className={`w-4 h-4 ${isFav ? "fill-marigold" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowDetails((prev) => !prev)}
            className={`p-1.5 rounded transition-colors ${
              showDetails ? "bg-fog text-ink" : "text-slate hover:text-ink hover:bg-fog"
            }`}
            title="Toggle Info (I)"
            aria-label="Toggle details"
          >
            <Info className="w-4 h-4" />
          </button>
          <div className="w-[1px] h-4 bg-rule mx-1" />
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Close (Esc)"
            aria-label="Close preview"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Previous Button */}
        {hasPrevious && (
          <button
            type="button"
            onClick={() => navigateTo(currentIndex - 1)}
            className="absolute left-4 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-sheet/80 hover:bg-sheet text-ink shadow border border-rule flex items-center justify-center transition-all opacity-80 hover:opacity-100"
            title="Previous (Left arrow)"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {/* Viewer Body with 180ms neighbour switch cross-slide */}
        <main className="flex-1 flex items-center justify-center relative overflow-hidden p-2 sm:p-4">
          {isLoadingMeta ? (
            <div className="flex flex-col items-center gap-2 text-sheet/70">
              <RefreshCw className="w-6 h-6 animate-spin" />
              <span className="text-xs">Loading item...</span>
            </div>
          ) : metaError ? (
            <div className="bg-sheet rounded-panel p-6 max-w-sm text-center border border-rule shadow">
              <AlertCircle className="w-8 h-8 text-fault mx-auto mb-2" />
              <h3 className="text-sm font-semibold text-ink mb-1">Item Not Available</h3>
              <p className="text-xs text-slate mb-4">{metaError}</p>
              <button
                type="button"
                onClick={handleClose}
                className="px-3 py-1.5 bg-fog hover:bg-rule/40 text-ink text-xs font-medium rounded-btn transition-colors"
              >
                Close Preview
              </button>
            </div>
          ) : activeItem ? (
            <AnimatePresence mode="popLayout" custom={slideDirection}>
              <m.div
                key={activeItem.id}
                custom={slideDirection}
                variants={{
                  enter: (d) => ({ x: d * 40, opacity: 0 }),
                  center: { x: 0, opacity: 1 },
                  exit: (d) => ({ x: -d * 40, opacity: 0 }),
                }}
                initial="enter"
                animate="center"
                exit="exit"
                transition={{
                  duration: 0.18,
                  ease: motionEasings.standard,
                }}
                className="w-full h-full flex items-center justify-center"
              >
                <ErrorBoundary key={activeItem.id}>
                  <ItemViewer
                    file={activeItem}
                    items={items}
                    currentIndex={currentIndex}
                    onNavigate={navigateTo}
                    onToggleBars={() => setBarsVisible((b) => !b)}
                    externalZoomDelta={externalZoomDelta}
                  />
                </ErrorBoundary>
              </m.div>
            </AnimatePresence>
          ) : null}
        </main>

        {/* Next Button */}
        {hasNext && (
          <button
            type="button"
            onClick={() => navigateTo(currentIndex + 1)}
            className="absolute right-4 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full bg-sheet/80 hover:bg-sheet text-ink shadow border border-rule flex items-center justify-center transition-all opacity-80 hover:opacity-100"
            title="Next (Right arrow)"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}

        {/* Side Details Panel (Slides 280px with image shifting smoothly) */}
        <AnimatePresence>
          {showDetails && activeItem && (
            <m.div
              key="lightbox-details-panel"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 280, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={motionSpring}
              className="h-full border-l border-rule bg-sheet shrink-0 z-20 shadow-lg overflow-hidden"
            >
              <div className="w-[280px] h-full">
                <DetailsPanel
                  item={activeItem}
                  folderPathName={mediaInfo?.folder_path || activeItem?.folder_path || "Home"}
                  mediaInfo={mediaInfo}
                  onClose={() => setShowDetails(false)}
                />
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </div>

      {/* Share & Move dialogs inside viewer */}
      {showShareDialog && activeItem && (
        <ShareDialog
          isOpen={showShareDialog}
          onClose={() => setShowShareDialog(false)}
          item={activeItem}
          onToast={() => {}}
        />
      )}
      {showMoveDialog && activeItem && (
        <MoveDialog
          isOpen={showMoveDialog}
          onClose={() => setShowMoveDialog(false)}
          itemsToMoveCount={1}
          onMove={async (targetFolderId) => {
            await driveApi.updateFile(activeItem.id, { folder_id: targetFolderId || "root" });
            setShowMoveDialog(false);
            onItemUpdated?.(activeItem.id);
          }}
        />
      )}

      {/* Filmstrip of neighbours */}
      {items && items.length > 1 && (barsVisible || showDetails) && (
        <div className="h-14 bg-sheet/90 border-t border-rule/50 flex items-center justify-start sm:justify-center px-4 shrink-0 overflow-x-auto gap-2 z-10 scrollbar-none">
          {items
            .slice(Math.max(0, currentIndex - 8), Math.min(items.length, currentIndex + 9))
            .map((it) => {
              const itIndex = items.findIndex((x) => x.id === it.id);
              const isCurrent = itIndex === currentIndex;
              return (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => navigateTo(itIndex)}
                  className={`relative w-10 h-10 rounded-[2px] overflow-hidden shrink-0 border transition-all ${
                    isCurrent
                      ? "ring-2 ring-marigold border-marigold scale-105 z-10"
                      : "border-rule/40 opacity-60 hover:opacity-100"
                  }`}
                  title={it.name}
                >
                  <FilmstripThumb item={it} />
                </button>
              );
            })}
        </div>
      )}

      {/* Bottom Status Bar */}
      <footer className="h-8 bg-sheet/95 border-t border-rule flex items-center justify-between px-4 text-slate text-xs shrink-0 tabular-nums">
        <div>
          {currentIndex >= 0 ? `${currentIndex + 1} of ${items.length}` : ""}
        </div>
        <div className="flex items-center gap-3">
          <span>{formatFileSize(activeItem?.size)}</span>
          {activeItem?.taken_at || activeItem?.created_at ? (
            <span>{formatDate(activeItem.taken_at || activeItem.created_at)}</span>
          ) : null}
        </div>
      </footer>
    </m.div>
  );
}

/**
 * Authenticated filmstrip neighbour thumbnail (never sends unauthenticated <img> requests)
 */
function FilmstripThumb({ item }) {
  const [failed, setFailed] = useState(false);
  const token = getToken();
  const mime = (item?.mime_type || "").toLowerCase();
  const isMedia = mime.startsWith("image/") || mime.startsWith("video/");

  if (!token || !isMedia || failed) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-fog">
        <FileTypeIcon mimeType={item?.mime_type} fileName={item?.name} size={16} />
      </div>
    );
  }

  return (
    <img
      src={`/api/files/${item.id}/thumbnail?size=sm&token=${encodeURIComponent(token)}`}
      alt=""
      className="w-full h-full object-cover"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

/**
 * ItemViewer Dispatches format-specific viewer components
 */
function ItemViewer({ file, items, currentIndex, onNavigate, onToggleBars, externalZoomDelta }) {
  if (file?.is_missing || file?.is_lost) {
    return (
      <div className="bg-sheet border border-rule rounded-panel p-6 max-w-sm text-center shadow-lg text-ink space-y-3">
        <AlertCircle className="w-9 h-9 text-fault mx-auto" />
        <h3 className="text-sm font-semibold">Missing in Telegram</h3>
        <p className="text-xs text-slate">
          This file could not be located in your Telegram storage channel ({file.name}).
        </p>
        <Link
          to="/settings/storage"
          className="inline-block px-3 py-1.5 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90"
        >
          Inspect integrity & storage
        </Link>
      </div>
    );
  }

  const category = getFileCategory(file.mime_type, file.name);
  const subtype = (file.subtype || "").toLowerCase();

  switch (category) {
    case "image":
      return (
        <ImageViewer
          file={file}
          onToggleBars={onToggleBars}
          externalZoomDelta={externalZoomDelta}
        />
      );
    case "video":
      return (
        <VideoViewer
          file={file}
          items={items}
          currentIndex={currentIndex}
          onNavigate={onNavigate}
        />
      );
    case "audio":
      return (
        <AudioViewer
          file={file}
          items={items}
          currentIndex={currentIndex}
          onNavigate={onNavigate}
        />
      );
    case "pdf":
      return (
        <Suspense fallback={<div className="text-sheet/70 text-xs">Loading PDF viewer...</div>}>
          <PdfViewer file={file} />
        </Suspense>
      );
    case "text":
    case "code":
      return (
        <Suspense fallback={<div className="text-sheet/70 text-xs">Loading text viewer...</div>}>
          <TextViewer file={file} />
        </Suspense>
      );
    case "archive":
      return (
        <Suspense fallback={<div className="text-sheet/70 text-xs">Reading archive...</div>}>
          <ArchiveViewer file={file} />
        </Suspense>
      );
    case "document":
    case "spreadsheet":
    case "presentation":
      return (
        <Suspense fallback={<div className="text-sheet/70 text-xs">Preparing document preview...</div>}>
          <OfficeViewer file={file} />
        </Suspense>
      );
    default:
      if (subtype === "ebook") {
        return (
          <Suspense fallback={<div className="text-sheet/70 text-xs">Loading ebook card...</div>}>
            <OfficeViewer file={file} />
          </Suspense>
        );
      }
      return <FallbackCard file={file} category={category} />;
  }
}

/**
 * 1. Image Viewer: Progressive load, 8x focal zoom, pan, fit/fill, rotate, original download progress.
 */
function ImageViewer({ file, onToggleBars, externalZoomDelta }) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [fitMode, setFitMode] = useState("contain"); // "contain" | "cover"
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });

  const { blobUrl: thumbUrl } = useThumbnail(file);
  const [fullUrl, setFullUrl] = useState(null);
  const [isFullLoading, setIsFullLoading] = useState(true);

  const [isViewingOriginal, setIsViewingOriginal] = useState(false);
  const [isLoadingOriginal, setIsLoadingOriginal] = useState(false);
  const [originalProgress, setOriginalProgress] = useState({ loaded: 0, total: file.size || 0, speedBps: 0 });
  const [originalUrl, setOriginalUrl] = useState(null);
  const originalAbortRef = useRef(null);

  useEffect(() => {
    if (externalZoomDelta) {
      setZoom((z) => Math.max(0.5, Math.min(8, Number((z + externalZoomDelta.delta).toFixed(2)))));
    }
  }, [externalZoomDelta]);

  const handleLoadOriginal = async () => {
    if (isLoadingOriginal) return;
    const ctrl = new AbortController();
    originalAbortRef.current = ctrl;
    setIsLoadingOriginal(true);
    setOriginalProgress({ loaded: 0, total: file.size || 0, speedBps: 0 });
    try {
      const token = authApi.getToken();
      const res = await fetch(`/api/files/${file.id}/download`, {
        signal: ctrl.signal,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to load original");
      const contentLen = parseInt(res.headers.get("content-length") || String(file.size || 0), 10);
      if (!res.body?.getReader) {
        const blob = await res.blob();
        setOriginalUrl(URL.createObjectURL(blob));
        setIsViewingOriginal(true);
        return;
      }
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      const startTime = performance.now();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
        setOriginalProgress({
          loaded,
          total: contentLen,
          speedBps: Math.round(loaded / elapsedSec),
        });
      }
      const blob = new Blob(chunks, { type: file.mime_type || "image/jpeg" });
      setOriginalUrl(URL.createObjectURL(blob));
      setIsViewingOriginal(true);
    } catch (err) {
      if (err?.name !== "AbortError") {
        // user canceled or network error
      }
    } finally {
      setIsLoadingOriginal(false);
      originalAbortRef.current = null;
    }
  };

  useEffect(() => {
    perf.mark("preview-open-start");
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setIsFullLoading(true);
    setFullUrl(null);
    setIsViewingOriginal(false);
    setOriginalUrl(null);

  const token = authApi.getToken();
  if (!token) {
    setIsFullLoading(false);
    return;
  }
  const abort = new AbortController();

  // Prefer preview derived size, fallback to download (note: 202 Pending is res.ok===true!)
  const url = `/api/files/${file.id}/thumbnail?size=preview`;
  fetch(url, {
    signal: abort.signal,
    headers: { Authorization: `Bearer ${token}` },
  })
    .then((res) => {
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (!res.ok || res.status === 202 || !contentType.startsWith("image/")) {
        // Fallback to original download if derived thumbnail is not yet ready
        return fetch(`/api/files/${file.id}/download`, {
          signal: abort.signal,
          headers: { Authorization: `Bearer ${token}` },
        }).then((r) => {
          if (!r.ok) throw new Error("Failed to load image");
          return r.blob();
        });
      }
      return res.blob();
    })
    .then((blob) => {
      if (abort.signal.aborted) return;
      const objUrl = URL.createObjectURL(blob);
      setFullUrl(objUrl);
      setIsFullLoading(false);
      requestAnimationFrame(() => {
        perf.measure("preview-first-pixels", "preview-open-start");
      });
    })
    .catch((err) => {
      if (err.name !== "AbortError") {
        setIsFullLoading(false);
      }
    });

    return () => {
      abort.abort();
      originalAbortRef.current?.abort?.();
    };
  }, [file.id]);

  // Revoke object URLs cleanly on unmount/item switch to prevent leaks across 200 cycles
  useEffect(() => {
    return () => {
      if (fullUrl) URL.revokeObjectURL(fullUrl);
    };
  }, [fullUrl]);

  useEffect(() => {
    return () => {
      if (originalUrl) URL.revokeObjectURL(originalUrl);
    };
  }, [originalUrl]);

  const handleWheel = (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.25 : 0.25;
    setZoom((z) => {
      const next = Math.max(0.5, Math.min(8, Number((z + delta).toFixed(2))));
      if (next <= 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleDoubleClick = () => {
    if (zoom === 1) {
      setZoom(2.5);
    } else {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  };

  const handleMouseDown = (e) => {
    if (zoom > 1) {
      setIsDragging(true);
      dragStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
    }
  };

  const handleMouseMove = (e) => {
    if (isDragging && zoom > 1) {
      setPan({
        x: e.clientX - dragStartRef.current.x,
        y: e.clientY - dragStartRef.current.y,
      });
    }
  };

  const handleMouseUp = () => setIsDragging(false);

  return (
    <div
      className="relative w-full h-full flex items-center justify-center overflow-hidden cursor-grab active:cursor-grabbing"
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onDoubleClick={handleDoubleClick}
      onClick={(e) => {
        if (e.target === e.currentTarget && onToggleBars) onToggleBars();
      }}
    >
      <div
        className="transition-transform duration-100 ease-out select-none max-w-full max-h-full flex items-center justify-center"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotation}deg)`,
        }}
      >
        {originalUrl || fullUrl || thumbUrl ? (
          <img
            src={originalUrl || fullUrl || thumbUrl}
            alt={file.name}
            className={`${
              fitMode === "cover" ? "w-[92vw] h-[82vh] object-cover" : "max-w-[90vw] max-h-[80vh] object-contain"
            } transition-opacity duration-300 ${
              originalUrl || fullUrl ? "opacity-100" : "opacity-80 blur-[1px]"
            }`}
            draggable={false}
          />
        ) : isFullLoading ? (
          <div className="flex flex-col items-center gap-2 text-sheet/70">
            <RefreshCw className="w-6 h-6 animate-spin" />
            <span className="text-xs">Loading image...</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-sheet/70">
            <AlertCircle className="w-6 h-6" />
            <span className="text-xs">Preview unavailable</span>
          </div>
        )}
      </div>

      {/* Floating Toolbar Controls */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-sheet/90 backdrop-blur border border-rule rounded-btn px-2.5 py-1 flex items-center gap-2 text-ink shadow z-10">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.35).toFixed(2))))}
          className="p-1 hover:bg-fog rounded"
          title="Zoom out (-)"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="text-xs font-mono w-12 text-center">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(8, Number((z + 0.35).toFixed(2))))}
          className="p-1 hover:bg-fog rounded"
          title="Zoom in (+)"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <div className="w-[1px] h-3 bg-rule" />
        <button
          type="button"
          onClick={() => setFitMode((m) => (m === "contain" ? "cover" : "contain"))}
          className="text-[11px] px-1.5 py-0.5 rounded hover:bg-fog text-ink"
          title="Toggle Fit / Fill"
        >
          {fitMode === "contain" ? "Fit" : "Fill"}
        </button>
        <button
          type="button"
          onClick={() => setRotation((r) => (r + 90) % 360)}
          className="p-1 hover:bg-fog rounded"
          title="Rotate 90°"
        >
          <RotateCw className="w-3.5 h-3.5" />
        </button>
        <div className="w-[1px] h-3 bg-rule" />
        {isViewingOriginal ? (
          <span className="text-[11px] px-2 py-0.5 rounded bg-marigold/20 text-marigold font-medium">Original</span>
        ) : isLoadingOriginal ? (
          <div className="flex items-center gap-1.5 text-[11px]">
            <span className="tabular-nums text-ink">
              {originalProgress.total > 0
                ? `${Math.min(100, Math.round((originalProgress.loaded / originalProgress.total) * 100))}%`
                : formatFileSize(originalProgress.loaded)}
              {originalProgress.speedBps > 0 ? ` (${formatFileSize(originalProgress.speedBps)}/s)` : ""}
            </span>
            <button
              type="button"
              onClick={() => originalAbortRef.current?.abort?.()}
              className="text-fault underline"
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleLoadOriginal}
            className="text-[11px] px-2 py-0.5 rounded hover:bg-fog text-ink font-medium transition-colors"
            title="Download & view full original resolution"
          >
            View original
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
            setRotation(0);
          }}
          className="p-1 hover:bg-fog rounded"
          title="Reset Fit (0)"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * 2. Video Viewer: Range streaming, 0.25x-3x, subtitles, aspect ratio, resume, stall hint, codec fallback.
 */
function VideoViewer({ file, items = [], currentIndex = -1, onNavigate }) {
  const videoRef = useRef(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [codecError, setCodecError] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [aspectMode, setAspectMode] = useState("fit"); // fit | fill | 16:9 | 4:3
  const [isBuffering, setIsBuffering] = useState(false);
  const [isSlowLoading, setIsSlowLoading] = useState(false);
  const [resumePromptSec, setResumePromptSec] = useState(0);
  const [subtitleTracks, setSubtitleTracks] = useState([]);
  const [activeSubId, setActiveSubId] = useState("");
  const { blobUrl: posterUrl } = useThumbnail(file);

  const [isControlsVisible, setIsControlsVisible] = useState(true);
  const idleTimerRef = useRef(null);
  const slowTimerRef = useRef(null);

  const resetIdleTimer = useCallback(() => {
    setIsControlsVisible(true);
    if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    idleTimerRef.current = setTimeout(() => {
      setIsControlsVisible(false);
    }, 2500);
  }, []);

  useEffect(() => {
    resetIdleTimer();
    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
    };
  }, [resetIdleTimer]);

  const token = authApi.getToken();
  const streamUrl = `/api/files/${file.id}/stream${token ? `?token=${encodeURIComponent(token)}` : ""}`;
  const posKey = `televault_vid_pos_${file.id}`;

  // Check saved resume position & load sidecar .srt/.vtt subtitles
  useEffect(() => {
    setCodecError(false);
    setResumePromptSec(0);
    setSubtitleTracks([]);
    setActiveSubId("");
    try {
      const savedPos = parseFloat(localStorage.getItem(posKey) || "0");
      if (savedPos > 5 && !isNaN(savedPos)) {
        setResumePromptSec(Math.floor(savedPos));
      }
    } catch {
      // ignore
    }

    const ctrl = new AbortController();
    driveApi
      .getSubtitles(file.id, { signal: ctrl.signal })
      .then((res) => {
        const list = res?.tracks || [];
        setSubtitleTracks(list);
        if (list.length > 0 && list[0].matched_name) {
          setActiveSubId(list[0].id);
        }
      })
      .catch(() => {});

    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: file.name, artist: "TeleVault" });
      } catch {
        // ignore
      }
    }

    const video = videoRef.current;
    const interval = setInterval(() => {
      if (video && !video.paused) {
        localStorage.setItem(posKey, String(video.currentTime));
      }
    }, 2000);

    return () => {
      ctrl.abort();
      clearInterval(interval);
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
      if (video) {
        localStorage.setItem(posKey, String(video.currentTime));
      }
    };
  }, [file.id, file.name, posKey]);

  // Video keyboard shortcuts: Space, J/L (10s), Arrows, F, M
  useEffect(() => {
    const onKeyDown = (e) => {
      const video = videoRef.current;
      if (!video) return;

      if (e.code === "Space") {
        e.preventDefault();
        video.paused ? video.play() : video.pause();
      } else if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 10);
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        video.currentTime = Math.min(video.duration || 999999, video.currentTime + 10);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        video.currentTime = Math.min(video.duration || 999999, video.currentTime + 5);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        video.volume = Math.min(1, video.volume + 0.1);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        video.volume = Math.max(0, video.volume - 0.1);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        if (document.fullscreenElement) {
          document.exitFullscreen?.();
        } else {
          video.requestFullscreen?.();
        }
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        video.muted = !video.muted;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const changeSpeed = (speed) => {
    setPlaybackSpeed(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  };

  const togglePip = async () => {
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (videoRef.current) {
        await videoRef.current.requestPictureInPicture();
      }
    } catch {
      // not supported
    }
  };

  if (codecError) {
    return (
      <div className="bg-sheet rounded-panel p-6 max-w-sm text-center border border-rule shadow">
        <AlertCircle className="w-8 h-8 text-slate mx-auto mb-2" />
        <h3 className="text-sm font-semibold text-ink mb-1">Unsupported Video Codec</h3>
        <p className="text-xs text-slate mb-4">
          This browser cannot decode this video codec directly. You can download the file to play it locally.
        </p>
        <a
          href={`/api/files/${file.id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`}
          download={file.name}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90 transition-opacity"
        >
          <Download className="w-3.5 h-3.5" />
          Download Video
        </a>
      </div>
    );
  }

  const prevVideoIdx = items
    .slice(0, Math.max(0, currentIndex))
    .reverse()
    .findIndex((it) => getFileCategory(it.mime_type, it.name) === "video");
  const nextVideoOffset = items
    .slice(currentIndex + 1)
    .findIndex((it) => getFileCategory(it.mime_type, it.name) === "video");

  const aspectClass =
    aspectMode === "fill"
      ? "w-[90vw] h-[75vh] object-cover"
      : aspectMode === "16:9"
        ? "aspect-video w-[85vw] max-h-[75vh] object-cover"
        : aspectMode === "4:3"
          ? "aspect-[4/3] w-[80vw] max-h-[75vh] object-cover"
          : "max-w-[90vw] max-h-[75vh] object-contain";

  return (
    <div
      onMouseMove={resetIdleTimer}
      onTouchStart={resetIdleTimer}
      className="relative w-full h-full flex flex-col items-center justify-center p-4"
    >
      {resumePromptSec > 0 && (
        <div className="mb-2 bg-sheet border border-rule rounded-btn px-3 py-1.5 text-xs text-ink flex items-center gap-3 shadow z-20">
          <span>
            Resume from {Math.floor(resumePromptSec / 60)}:{String(resumePromptSec % 60).padStart(2, "0")}?
          </span>
          <button
            type="button"
            onClick={() => {
              if (videoRef.current) videoRef.current.currentTime = resumePromptSec;
              setResumePromptSec(0);
            }}
            className="px-2 py-0.5 bg-ink text-sheet rounded text-[11px] font-medium"
          >
            Resume
          </button>
          <button
            type="button"
            onClick={() => setResumePromptSec(0)}
            className="text-slate hover:text-ink text-[11px]"
          >
            Start over
          </button>
        </div>
      )}

      <div className="relative flex items-center justify-center">
        <video
          ref={videoRef}
          src={streamUrl}
          poster={posterUrl || undefined}
          controls={!isLocked}
          loop={isLooping}
          playsInline
          onWaiting={() => {
            setIsBuffering(true);
            if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
            slowTimerRef.current = setTimeout(() => setIsSlowLoading(true), 6000);
          }}
          onPlaying={() => {
            setIsBuffering(false);
            setIsSlowLoading(false);
            if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
          }}
          onCanPlay={() => {
            setIsBuffering(false);
            setIsSlowLoading(false);
            if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
          }}
          onError={() => setCodecError(true)}
          className={`${aspectClass} rounded-panel bg-black shadow-lg`}
        >
          {subtitleTracks.map((tr) => (
            <track
              key={tr.id}
              kind="subtitles"
              label={tr.name}
              srcLang={tr.lang || "en"}
              src={`${tr.url}${token ? `?token=${encodeURIComponent(token)}` : ""}`}
              default={tr.id === activeSubId}
            />
          ))}
        </video>

        {isBuffering && (
          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none gap-2">
            <RefreshCw className="w-7 h-7 animate-spin text-white" />
            {isSlowLoading && (
              <span className="px-2.5 py-1 rounded bg-ink/85 text-sheet text-[11px]">
                Telegram is slow, still loading...
              </span>
            )}
          </div>
        )}
      </div>

      {/* Controls Bar */}
      <div
        className={`mt-3 flex flex-wrap items-center gap-2 bg-sheet/95 border border-rule px-3 py-1.5 rounded-btn text-xs text-ink shadow transition-opacity duration-200 ${
          isControlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        {!isLocked && (
          <>
            {prevVideoIdx >= 0 && (
              <button
                type="button"
                onClick={() => onNavigate?.(currentIndex - 1 - prevVideoIdx)}
                className="p-1 hover:bg-fog rounded"
                title="Previous video"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
            )}
            {nextVideoOffset >= 0 && (
              <button
                type="button"
                onClick={() => onNavigate?.(currentIndex + 1 + nextVideoOffset)}
                className="p-1 hover:bg-fog rounded"
                title="Next video"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            )}
            {[0.25, 0.5, 1, 1.5, 2, 3].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => changeSpeed(s)}
                className={`px-1.5 py-0.5 rounded text-[11px] ${
                  playbackSpeed === s ? "bg-ink text-sheet font-semibold" : "hover:bg-fog text-slate"
                }`}
              >
                {s}x
              </button>
            ))}
            <button
              type="button"
              onClick={() => setIsLooping((l) => !l)}
              className={`px-1.5 py-0.5 rounded ${isLooping ? "bg-ink text-sheet" : "text-slate hover:bg-fog"}`}
              title="Toggle loop"
            >
              <Repeat className="w-3.5 h-3.5" />
            </button>
            <select
              aria-label="Video aspect ratio"
              value={aspectMode}
              onChange={(e) => setAspectMode(e.target.value)}
              className="bg-fog border border-rule rounded px-1.5 py-0.5 text-[11px] outline-none"
            >
              <option value="fit">Fit</option>
              <option value="fill">Fill</option>
              <option value="16:9">16:9</option>
              <option value="4:3">4:3</option>
            </select>
            {subtitleTracks.length > 0 && (
              <div className="flex items-center gap-1">
                <Subtitles className="w-3.5 h-3.5 text-slate" />
                <select
                  aria-label="Subtitle track"
                  value={activeSubId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setActiveSubId(nextId);
                    const tracks = videoRef.current?.textTracks;
                    if (tracks) {
                      for (let i = 0; i < tracks.length; i++) {
                        tracks[i].mode = tracks[i].label === subtitleTracks.find((t) => t.id === nextId)?.name ? "showing" : "disabled";
                      }
                    }
                  }}
                  className="bg-fog border border-rule rounded px-1.5 py-0.5 text-[11px] outline-none"
                >
                  <option value="">Subtitles off</option>
                  {subtitleTracks.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {tr.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <button
              type="button"
              onClick={togglePip}
              className="text-slate hover:text-ink hover:bg-fog px-2 py-0.5 rounded transition-colors"
              title="Picture in Picture"
            >
              PiP
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => setIsLocked((k) => !k)}
          className={`p-1 rounded ${isLocked ? "bg-marigold/20 text-marigold" : "text-slate hover:bg-fog"}`}
          title={isLocked ? "Unlock controls" : "Lock controls"}
          aria-label="Toggle lock controls"
        >
          {isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
}

/**
 * 3. Audio Player: Queue navigation, speed, shuffle/repeat, sleep timer, MediaSession.
 */
function AudioViewer({ file, items = [], currentIndex = -1, onNavigate }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("off"); // off | all | one
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [volume, setVolume] = useState(() => {
    try {
      return parseFloat(localStorage.getItem("televault_audio_volume") || "0.8");
    } catch {
      return 0.8;
    }
  });

  const token = authApi.getToken();
  const streamUrl = `/api/files/${file.id}/stream${token ? `?token=${encodeURIComponent(token)}` : ""}`;

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    if (!sleepMinutes) return;
    const t = setTimeout(() => {
      audioRef.current?.pause();
      setSleepMinutes(0);
    }, sleepMinutes * 60 * 1000);
    return () => clearTimeout(t);
  }, [sleepMinutes]);

  useEffect(() => {
    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({ title: file.name, artist: "TeleVault" });
        navigator.mediaSession.setActionHandler("play", () => audioRef.current?.play());
        navigator.mediaSession.setActionHandler("pause", () => audioRef.current?.pause());
      } catch {
        // ignore
      }
    }
  }, [file.name]);

  const audioIndices = items
    .map((it, idx) => (getFileCategory(it.mime_type, it.name) === "audio" ? idx : -1))
    .filter((i) => i >= 0);

  const playNextAudio = () => {
    if (repeatMode === "one" && audioRef.current) {
      audioRef.current.currentTime = 0;
      audioRef.current.play();
      return;
    }
    if (!audioIndices.length) return;
    if (shuffle) {
      const pick = audioIndices[Math.floor(Math.random() * audioIndices.length)];
      onNavigate?.(pick);
      return;
    }
    const posInQueue = audioIndices.indexOf(currentIndex);
    if (posInQueue >= 0 && posInQueue + 1 < audioIndices.length) {
      onNavigate?.(audioIndices[posInQueue + 1]);
    } else if (repeatMode === "all") {
      onNavigate?.(audioIndices[0]);
    }
  };

  const playPrevAudio = () => {
    const posInQueue = audioIndices.indexOf(currentIndex);
    if (posInQueue > 0) {
      onNavigate?.(audioIndices[posInQueue - 1]);
    }
  };

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (isPlaying) audioRef.current.pause();
    else audioRef.current.play();
  };

  const handleTimeUpdate = () => {
    if (audioRef.current) {
      setCurrentTime(audioRef.current.currentTime);
      setDuration(audioRef.current.duration || 0);
    }
  };

  const handleSeek = (e) => {
    const val = parseFloat(e.target.value);
    setCurrentTime(val);
    if (audioRef.current) audioRef.current.currentTime = val;
  };

  const handleVolumeChange = (e) => {
    const v = parseFloat(e.target.value);
    setVolume(v);
    localStorage.setItem("televault_audio_volume", String(v));
  };

  const formatTime = (secs) => {
    if (isNaN(secs) || secs < 0) return "0:00";
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}:${s < 10 ? "0" : ""}${s}`;
  };

  return (
    <div className="bg-sheet border border-rule rounded-panel p-6 w-full max-w-md shadow-lg text-ink space-y-4">
      <audio
        ref={audioRef}
        src={streamUrl}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={playNextAudio}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleTimeUpdate}
      />

      <div className="flex items-center gap-4">
        <div className="w-12 h-12 rounded bg-fog flex items-center justify-center shrink-0 border border-rule">
          <FileTypeIcon mimeType={file.mime_type} fileName={file.name} size={24} />
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold truncate">{file.name}</h4>
          <span className="text-xs text-slate">{formatFileSize(file.size)}</span>
        </div>
      </div>

      <div className="space-y-1">
        <input
          type="range"
          aria-label="Audio seek bar"
          min={0}
          max={duration || 100}
          step={0.1}
          value={currentTime}
          onChange={handleSeek}
          className="w-full h-1.5 bg-fog rounded-lg appearance-none cursor-pointer accent-slate"
        />
        <div className="flex justify-between text-[11px] text-slate tabular-nums">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShuffle((s) => !s)}
            className={`p-1.5 rounded ${shuffle ? "bg-ink text-sheet" : "text-slate hover:bg-fog"}`}
            title="Shuffle queue"
          >
            <Shuffle className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={playPrevAudio}
            disabled={audioIndices.indexOf(currentIndex) <= 0}
            className="p-1.5 rounded text-ink hover:bg-fog disabled:opacity-40"
            title="Previous track"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? "Pause audio" : "Play audio"}
            className="w-10 h-10 rounded-full bg-ink text-sheet flex items-center justify-center hover:opacity-90 transition-opacity"
          >
            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>
          <button
            type="button"
            onClick={playNextAudio}
            disabled={audioIndices.length <= 1 && repeatMode === "off"}
            className="p-1.5 rounded text-ink hover:bg-fog disabled:opacity-40"
            title="Next track"
          >
            <SkipForward className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              setRepeatMode((r) => (r === "off" ? "all" : r === "all" ? "one" : "off"))
            }
            className={`px-1.5 py-1 rounded text-[11px] flex items-center gap-0.5 ${
              repeatMode !== "off" ? "bg-ink text-sheet" : "text-slate hover:bg-fog"
            }`}
            title={`Repeat: ${repeatMode}`}
          >
            <Repeat className="w-3.5 h-3.5" />
            {repeatMode === "one" && <span>1</span>}
          </button>
        </div>

        <div className="flex items-center gap-2 text-slate">
          {volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          <input
            type="range"
            aria-label="Audio volume"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={handleVolumeChange}
            className="w-16 h-1 bg-fog rounded-lg appearance-none cursor-pointer accent-slate"
          />
        </div>
      </div>

      {/* Speed & Sleep Timer */}
      <div className="pt-2 border-t border-rule flex items-center justify-between text-xs text-slate">
        <div className="flex items-center gap-1">
          {[0.75, 1, 1.25, 1.5, 2].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSpeed(s)}
              className={`px-1.5 py-0.5 rounded text-[11px] ${
                speed === s ? "bg-ink text-sheet font-semibold" : "hover:bg-fog"
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <Clock className="w-3.5 h-3.5" />
          <select
            aria-label="Audio sleep timer"
            value={sleepMinutes}
            onChange={(e) => setSleepMinutes(Number(e.target.value))}
            className="bg-fog border border-rule rounded px-1.5 py-0.5 text-[11px] text-ink outline-none"
          >
            <option value={0}>Sleep off</option>
            <option value={15}>15 min</option>
            <option value={30}>30 min</option>
            <option value={60}>60 min</option>
          </select>
        </div>
      </div>
    </div>
  );
}

/**
 * 6. Fallback Card for Office files, archives, and unknown types
 */
function FallbackCard({ file, category }) {
  const token = authApi.getToken();
  const downloadUrl = `/api/files/${file.id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}`;

  return (
    <div className="bg-sheet border border-rule rounded-panel p-8 max-w-sm w-full text-center shadow-lg text-ink">
      <div className="w-16 h-16 rounded-panel bg-fog border border-rule flex items-center justify-center mx-auto mb-4">
        <FileTypeIcon mimeType={file.mime_type} fileName={file.name} category={category} size={32} />
      </div>

      <h3 className="text-base font-semibold truncate mb-1" title={file.name}>
        {file.name}
      </h3>
      <p className="text-xs text-slate mb-1">{file.mime_type || "Unknown file type"}</p>
      <p className="text-xs text-slate tabular-nums mb-6">{formatFileSize(file.size)}</p>

      <a
        href={downloadUrl}
        download={file.name}
        className="inline-flex items-center justify-center gap-2 w-full py-2 px-4 bg-ink text-sheet text-xs font-semibold rounded-btn hover:opacity-90 transition-opacity"
      >
        <Download className="w-4 h-4" />
        Download File
      </a>
    </div>
  );
}

