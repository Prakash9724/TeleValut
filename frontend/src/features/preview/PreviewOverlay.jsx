import React, { useCallback, useEffect, useRef, useState, Suspense, lazy } from "react";
import { useSearchParams } from "react-router-dom";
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
  FileText,
  AlertCircle,
  RefreshCw,
  Sliders,
} from "lucide-react";
import { authApi, driveApi, getToken } from "../../lib/api";
import { useThumbnail, preloadThumbnail } from "../media/useThumbnail";
import { FileTypeIcon, getFileCategory } from "../media/FileTypeIcon";
import { DetailsPanel } from "../../components/details-panel";
import { ErrorBoundary } from "../../components/error-boundary";
import { perf } from "../../lib/perf";
import { favoritesStore } from "../../lib/features";
import { m, AnimatePresence, motionSpring, motionEasings } from "../../lib/motion";

const PdfViewer = lazy(() => import("./PdfViewer"));
const TextViewer = lazy(() => import("./TextViewer"));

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
  const [isLoadingMeta, setIsLoadingMeta] = useState(false);
  const [metaError, setMetaError] = useState(null);
  const [showDetails, setShowDetails] = useState(false);
  const [isFav, setIsFav] = useState(false);

  useEffect(() => {
    if (activeItem) {
      setIsFav(favoritesStore.isFavorite(activeItem.id));
    }
  }, [activeItem]);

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

  // Keyboard navigation
  useEffect(() => {
    if (!previewId) return;

    const onKeyDown = (e) => {
      // Don't intercept if user is typing in an input
      if (["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName)) return;

      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      } else if (e.key === "ArrowLeft" && hasPrevious) {
        e.preventDefault();
        navigateTo(currentIndex - 1);
      } else if (e.key === "ArrowRight" && hasNext) {
        e.preventDefault();
        navigateTo(currentIndex + 1);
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
  }, [previewId, hasPrevious, hasNext, currentIndex, navigateTo, handleClose]);

  // Touch swipe support
  const touchStartXRef = useRef(null);
  const handleTouchStart = (e) => {
    touchStartXRef.current = e.touches[0].clientX;
  };
  const handleTouchEnd = (e) => {
    if (touchStartXRef.current === null) return;
    const diff = e.changedTouches[0].clientX - touchStartXRef.current;
    if (diff > 50 && hasPrevious) {
      navigateTo(currentIndex - 1);
    } else if (diff < -50 && hasNext) {
      navigateTo(currentIndex + 1);
    }
    touchStartXRef.current = null;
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
      {/* Top Bar */}
      <header className="h-12 bg-sheet/95 border-b border-rule flex items-center justify-between px-4 text-ink shrink-0 z-10">
        <div className="flex items-center gap-3 min-w-0 mr-4">
          <FileTypeIcon mimeType={activeItem?.mime_type} fileName={activeItem?.name} size={18} />
          <h2 className="text-sm font-medium truncate max-w-sm sm:max-w-md md:max-w-lg">
            {activeItem?.name || "Loading..."}
          </h2>
        </div>

        {/* Action icons */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleDownload}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Download (D)"
          >
            <Download className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleShare}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Copy share link"
          >
            <Share2 className="w-4 h-4" />
          </button>
          {!readOnly && (
            <button
              type="button"
              onClick={handleDelete}
              className="p-1.5 rounded hover:bg-fog text-slate hover:text-fault transition-colors"
              title="Delete item"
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
          >
            <Star className={`w-4 h-4 ${isFav ? "fill-marigold" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowDetails((prev) => !prev)}
            className={`p-1.5 rounded transition-colors ${
              showDetails ? "bg-fog text-ink" : "text-slate hover:text-ink hover:bg-fog"
            }`}
            title="Toggle Details"
          >
            <Info className="w-4 h-4" />
          </button>
          <div className="w-[1px] h-4 bg-rule mx-1" />
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded hover:bg-fog text-slate hover:text-ink transition-colors"
            title="Close (Esc)"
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
                  <ItemViewer file={activeItem} />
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
                <DetailsPanel item={activeItem} onClose={() => setShowDetails(false)} />
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </div>

      {/* Filmstrip of neighbours */}
      {items && items.length > 1 && (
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
function ItemViewer({ file }) {
  const category = getFileCategory(file.mime_type, file.name);

  switch (category) {
    case "image":
      return <ImageViewer file={file} />;
    case "video":
      return <VideoViewer file={file} />;
    case "audio":
      return <AudioViewer file={file} />;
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
    default:
      return <FallbackCard file={file} category={category} />;
  }
}

/**
 * 1. Image Viewer: Low-res thumbnail first, smooth swap, zoom (wheel, click), pan, rotate.
 */
function ImageViewer({ file }) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });

  // Thumbnail low-res
  const { blobUrl: thumbUrl } = useThumbnail(file);

  // Full image high-res
  const [fullUrl, setFullUrl] = useState(null);
  const [isFullLoading, setIsFullLoading] = useState(true);

  // Original raw file
  const [isViewingOriginal, setIsViewingOriginal] = useState(false);
  const [isLoadingOriginal, setIsLoadingOriginal] = useState(false);
  const [originalUrl, setOriginalUrl] = useState(null);

  const handleLoadOriginal = async () => {
    setIsLoadingOriginal(true);
    try {
      const token = authApi.getToken();
      const res = await fetch(`/api/files/${file.id}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error("Failed to load original");
      const blob = await res.blob();
      setOriginalUrl(URL.createObjectURL(blob));
      setIsViewingOriginal(true);
    } catch {
      alert("Failed to load original image");
    } finally {
      setIsLoadingOriginal(false);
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
    };
  }, [file.id]);

  const handleWheel = (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.2 : 0.2;
    setZoom((z) => Math.max(0.5, Math.min(5, z + delta)));
  };

  const handleDoubleClick = () => {
    if (zoom === 1) {
      setZoom(2);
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
            className={`max-w-[90vw] max-h-[80vh] object-contain transition-opacity duration-300 ${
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
          onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
          className="p-1 hover:bg-fog rounded"
          title="Zoom out"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="text-xs font-mono w-12 text-center">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(5, z + 0.25))}
          className="p-1 hover:bg-fog rounded"
          title="Zoom in"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <div className="w-[1px] h-3 bg-rule" />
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
        ) : (
          <button
            type="button"
            onClick={handleLoadOriginal}
            disabled={isLoadingOriginal}
            className="text-[11px] px-2 py-0.5 rounded hover:bg-fog text-ink font-medium transition-colors"
            title="Download & view full original resolution"
          >
            {isLoadingOriginal ? "Loading..." : "View original"}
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
          title="Reset Fit"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

/**
 * 2. Video Viewer: Native Range streaming, remembers position, PiP, speed menu, keyboard.
 */
function VideoViewer({ file }) {
  const videoRef = useRef(null);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [codecError, setCodecError] = useState(false);
  const { blobUrl: posterUrl } = useThumbnail(file);

  const [isControlsVisible, setIsControlsVisible] = useState(true);
  const idleTimerRef = useRef(null);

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

  // Restore saved position
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    try {
      const savedPos = parseFloat(localStorage.getItem(posKey) || "0");
      if (savedPos > 0 && !isNaN(savedPos)) {
        video.currentTime = savedPos;
      }
    } catch {
      // ignore
    }

    const interval = setInterval(() => {
      if (video && !video.paused) {
        localStorage.setItem(posKey, String(video.currentTime));
      }
    }, 2000);

    return () => {
      clearInterval(interval);
      if (video) {
        localStorage.setItem(posKey, String(video.currentTime));
      }
    };
  }, [file.id, posKey]);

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

  return (
    <div
      onMouseMove={resetIdleTimer}
      onTouchStart={resetIdleTimer}
      className="relative w-full h-full flex flex-col items-center justify-center p-4"
    >
      <video
        ref={videoRef}
        src={streamUrl}
        poster={posterUrl || undefined}
        controls
        playsInline
        onError={() => setCodecError(true)}
        className="max-w-[90vw] max-h-[75vh] rounded-panel bg-black shadow-lg"
      />

      {/* Speed & PiP controls (auto-fades after 2.5s idle) */}
      <div
        className={`mt-3 flex items-center gap-2 bg-sheet/90 border border-rule px-3 py-1.5 rounded-btn text-xs text-ink shadow transition-opacity duration-200 ${
          isControlsVisible ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <span className="text-slate font-medium">Speed:</span>
        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => changeSpeed(s)}
            className={`px-1.5 py-0.5 rounded text-xs ${
              playbackSpeed === s ? "bg-ink text-sheet font-semibold" : "hover:bg-fog text-slate"
            }`}
          >
            {s}x
          </button>
        ))}
        <div className="w-[1px] h-3 bg-rule mx-1" />
        <button
          type="button"
          onClick={togglePip}
          className="text-slate hover:text-ink hover:bg-fog px-2 py-0.5 rounded transition-colors"
          title="Picture in Picture"
        >
          PiP
        </button>
      </div>
    </div>
  );
}

/**
 * 3. Audio Player: Compact player with title, scrubber, remembers volume.
 */
function AudioViewer({ file }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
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
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [volume]);

  const togglePlay = () => {
    if (!audioRef.current) return;
    if (isPlaying) {
      audioRef.current.pause();
    } else {
      audioRef.current.play();
    }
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
    if (audioRef.current) {
      audioRef.current.currentTime = val;
    }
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
    <div className="bg-sheet border border-rule rounded-panel p-6 w-full max-w-md shadow-lg text-ink">
      <audio
        ref={audioRef}
        src={streamUrl}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={handleTimeUpdate}
      />

      <div className="flex items-center gap-4 mb-4">
        <div className="w-12 h-12 rounded bg-fog flex items-center justify-center shrink-0 border border-rule">
          <FileTypeIcon mimeType={file.mime_type} fileName={file.name} size={24} />
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold truncate">{file.name}</h4>
          <span className="text-xs text-slate">{formatFileSize(file.size)}</span>
        </div>
      </div>

      {/* Scrubber */}
      <div className="space-y-1 mb-4">
        <input
          type="range"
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

      {/* Controls */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="w-10 h-10 rounded-full bg-ink text-sheet flex items-center justify-center hover:opacity-90 transition-opacity"
          >
            {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
          </button>
        </div>

        {/* Volume */}
        <div className="flex items-center gap-2 text-slate">
          {volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={volume}
            onChange={handleVolumeChange}
            className="w-20 h-1 bg-fog rounded-lg appearance-none cursor-pointer accent-slate"
          />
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

