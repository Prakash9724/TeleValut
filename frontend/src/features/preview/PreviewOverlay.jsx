import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import DOMPurify from "dompurify";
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
  WrapText,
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

  // Store trigger element to restore focus on close
  const triggerElementRef = useRef(null);
  const overlayRef = useRef(null);

  // Track position in list
  const currentIndex = items.findIndex((it) => it.id === previewId);
  const hasPrevious = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < items.length - 1;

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

  // Preload neighbouring items
  useEffect(() => {
    if (currentIndex >= 0) {
      if (currentIndex > 0) {
        preloadThumbnail(items[currentIndex - 1].id);
      }
      if (currentIndex < items.length - 1) {
        preloadThumbnail(items[currentIndex + 1].id);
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
    <div
      ref={overlayRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${activeItem?.name || "file"}`}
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

        {/* Viewer Body */}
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
            <ErrorBoundary key={activeItem.id}>
              <ItemViewer file={activeItem} />
            </ErrorBoundary>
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

        {/* Side Details Panel */}
        {showDetails && activeItem && (
          <div className="w-80 h-full border-l border-rule bg-sheet shrink-0 z-20 shadow-lg">
            <DetailsPanel item={activeItem} onClose={() => setShowDetails(false)} />
          </div>
        )}
      </div>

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
    </div>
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
      return <PdfViewer file={file} />;
    case "text":
    case "code":
      return <TextViewer file={file} />;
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

  useEffect(() => {
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    setIsFullLoading(true);
    setFullUrl(null);

    const token = authApi.getToken();
    const abort = new AbortController();

    fetch(`/api/files/${file.id}/download`, {
      signal: abort.signal,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load image");
        return res.blob();
      })
      .then((blob) => {
        setFullUrl(URL.createObjectURL(blob));
        setIsFullLoading(false);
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
        <img
          src={fullUrl || thumbUrl}
          alt={file.name}
          className={`max-w-[90vw] max-h-[80vh] object-contain transition-opacity duration-300 ${
            fullUrl ? "opacity-100" : "opacity-80 blur-[1px]"
          }`}
          draggable={false}
        />
      </div>

      {/* Floating Toolbar Controls */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 bg-sheet/90 backdrop-blur border border-rule rounded-btn px-2 py-1 flex items-center gap-2 text-ink shadow z-10">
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
    <div className="relative w-full h-full flex flex-col items-center justify-center p-4">
      <video
        ref={videoRef}
        src={streamUrl}
        poster={posterUrl || undefined}
        controls
        playsInline
        onError={() => setCodecError(true)}
        className="max-w-[90vw] max-h-[75vh] rounded-panel bg-black shadow-lg"
      />

      {/* Speed & PiP controls */}
      <div className="mt-3 flex items-center gap-2 bg-sheet/90 border border-rule px-3 py-1.5 rounded-btn text-xs text-ink shadow">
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
 * 4. PDF Viewer: Native browser viewer in sandboxed iframe with fallback
 */
function PdfViewer({ file }) {
  const [loadError, setLoadError] = useState(false);
  const token = authApi.getToken();
  const pdfUrl = `/api/files/${file.id}/download${token ? `?token=${encodeURIComponent(token)}` : ""}#toolbar=1`;

  if (loadError) {
    return (
      <div className="bg-sheet rounded-panel p-6 max-w-sm text-center border border-rule shadow">
        <FileText className="w-10 h-10 text-slate mx-auto mb-2" />
        <h3 className="text-sm font-semibold text-ink mb-1">{file.name}</h3>
        <p className="text-xs text-slate mb-4">
          Browser PDF preview is blocked or not supported. Download the document to view it.
        </p>
        <a
          href={pdfUrl}
          download={file.name}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90"
        >
          <Download className="w-3.5 h-3.5" />
          Download PDF
        </a>
      </div>
    );
  }

  return (
    <div className="w-full h-full p-2 sm:p-4 flex flex-col">
      <iframe
        src={pdfUrl}
        title={file.name}
        onError={() => setLoadError(true)}
        className="w-full h-full rounded-panel border border-rule bg-sheet shadow-lg"
      />
    </div>
  );
}

/**
 * 5. Text / Code / JSON / Markdown / CSV: Plain text viewer with line numbers & wrap toggle.
 * Loads first 1 MB with notice. DOMPurify for markdown. 500-row table for CSV.
 */
function TextViewer({ file }) {
  const [text, setText] = useState("");
  const [isTruncated, setIsTruncated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [wrapLines, setWrapLines] = useState(false);
  const [renderMode, setRenderMode] = useState("raw"); // "raw" | "formatted"

  const isMarkdown = file.name.endsWith(".md") || file.name.endsWith(".markdown");
  const isCsv = file.name.endsWith(".csv");

  useEffect(() => {
    setIsLoading(true);
    const token = authApi.getToken();

    fetch(`/api/files/${file.id}/download`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        Range: "bytes=0-1048576", // First 1 MB
      },
    })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load text");
        if (file.size > 1048576) setIsTruncated(true);
        return res.text();
      })
      .then((data) => {
        setText(data);
        setIsLoading(false);
        if (isMarkdown || isCsv) {
          setRenderMode("formatted");
        }
      })
      .catch(() => {
        setIsLoading(false);
      });
  }, [file.id, file.size, isMarkdown, isCsv]);

  if (isLoading) {
    return (
      <div className="flex flex-col items-center gap-2 text-sheet/70">
        <RefreshCw className="w-6 h-6 animate-spin" />
        <span className="text-xs">Loading text preview...</span>
      </div>
    );
  }

  const lines = text.split("\n");

  return (
    <div className="w-full max-w-4xl h-[80vh] bg-sheet border border-rule rounded-panel flex flex-col shadow-lg overflow-hidden">
      {/* Viewer Header */}
      <div className="h-10 px-4 border-b border-rule flex items-center justify-between bg-fog/40 text-xs text-ink shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-slate">
            {lines.length} lines • {formatFileSize(file.size)}
          </span>
          {isTruncated && (
            <span className="text-[11px] text-marigold font-medium bg-marigold/10 px-1.5 py-0.5 rounded">
              Showing first 1 MB
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {(isMarkdown || isCsv) && (
            <div className="flex items-center border border-rule rounded-btn overflow-hidden">
              <button
                type="button"
                onClick={() => setRenderMode("formatted")}
                className={`px-2 py-0.5 text-xs ${
                  renderMode === "formatted" ? "bg-ink text-sheet font-medium" : "text-slate hover:bg-fog"
                }`}
              >
                Formatted
              </button>
              <button
                type="button"
                onClick={() => setRenderMode("raw")}
                className={`px-2 py-0.5 text-xs ${
                  renderMode === "raw" ? "bg-ink text-sheet font-medium" : "text-slate hover:bg-fog"
                }`}
              >
                Raw Text
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setWrapLines((w) => !w)}
            className={`p-1 rounded text-xs flex items-center gap-1 border border-rule ${
              wrapLines ? "bg-fog text-ink" : "text-slate hover:bg-fog"
            }`}
            title="Toggle word wrap"
          >
            <WrapText className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Wrap</span>
          </button>
        </div>
      </div>

      {/* Viewer Content */}
      <div className="flex-1 overflow-auto p-4 font-mono text-xs text-ink">
        {renderMode === "formatted" && isMarkdown ? (
          <div
            className="prose prose-sm max-w-none text-ink font-sans leading-relaxed"
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(text) }}
          />
        ) : renderMode === "formatted" && isCsv ? (
          <CsvTable rawText={text} />
        ) : (
          <div className="flex select-text">
            {/* Line Numbers */}
            <div className="select-none pr-4 text-slate/40 text-right tabular-nums border-r border-rule/50 mr-4 shrink-0">
              {lines.map((_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            {/* Text lines */}
            <pre className={`flex-1 m-0 ${wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre"}`}>
              {text}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Clean CSV Table for up to 500 rows
 */
function CsvTable({ rawText }) {
  const rows = rawText
    .split("\n")
    .slice(0, 500)
    .map((r) => r.split(","));
  const headers = rows[0] || [];
  const bodyRows = rows.slice(1);

  return (
    <div className="overflow-x-auto font-sans">
      <table className="w-full border-collapse text-xs text-left">
        <thead>
          <tr className="bg-fog/60 border-b border-rule">
            {headers.map((h, i) => (
              <th key={i} className="p-2 font-semibold text-slate border-r border-rule/40 last:border-r-0">
                {h.trim()}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bodyRows.map((row, rIdx) => (
            <tr key={rIdx} className="border-b border-rule/30 hover:bg-fog/30">
              {row.map((cell, cIdx) => (
                <td key={cIdx} className="p-2 text-ink border-r border-rule/20 last:border-r-0">
                  {cell.trim()}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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

