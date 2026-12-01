import React, { useState, useEffect, useRef, useCallback } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { getBlurHashDataUrl } from "../lib/blurhash-canvas";
import { imageLoaderQueue } from "../lib/image-loader";
import { networkQuality } from "../lib/network-quality";
import { thumbnailCache } from "../features/media/useThumbnail";
import { FileTypeIcon } from "../features/media/FileTypeIcon";
import { getToken } from "../lib/api";

/**
 * OptimizedImage
 * - Supports either `file` object or individual props (fileId, dominantColor, blurhash, etc.)
 * - 4 States: loading (shimmer + dark-aware placeholder), ready (decoded fade-in),
 *             pending (HTTP 202: quiet "Preparing preview" badge + backoff retry),
 *             failed (icon + single "Retry" button, error logged).
 * - Zero layout shift with aspect-ratio preservation.
 */
export function OptimizedImage({
  file,
  fileId,
  mimeType,
  width: propWidth,
  height: propHeight,
  aspectRatio: propAspectRatio,
  dominantColor: propDominantColor,
  blurhash: propBlurhash,
  size = "sm",
  alt = "",
  className = "",
  isPriority = false,
  aspectRatioOverride = null,
  onClick,
}) {
  // Normalize file object
  const actualFile = file || {
    id: fileId,
    mime_type: mimeType,
    width: propWidth,
    height: propHeight,
    aspect_ratio: propAspectRatio,
    dominant_color: propDominantColor,
    blurhash: propBlurhash,
  };

  const id = actualFile?.id;
  const containerRef = useRef(null);
  const [inView, setInView] = useState(isPriority);
  const [imageSrc, setImageSrc] = useState(() => (id ? thumbnailCache.get(id) : null));
  const [isDecoded, setIsDecoded] = useState(() => (id ? thumbnailCache.has(id) : false));

  // States: "loading" | "ready" | "pending" | "failed"
  const [status, setStatus] = useState(() => {
    if (id && thumbnailCache.has(id)) return "ready";
    return "loading";
  });
  const [retryAttempt, setRetryAttempt] = useState(0);

  // Compute fixed aspect-ratio box from backend width & height
  const width = actualFile?.width;
  const height = actualFile?.height;
  const aspectRatio =
    aspectRatioOverride ||
    actualFile?.aspect_ratio ||
    (width && height && height > 0 ? `${width} / ${height}` : "4 / 3");

  const dominantColor = actualFile?.dominant_color || "var(--tv-fog)";
  const blurHashDataUrl = actualFile?.blurhash
    ? getBlurHashDataUrl(actualFile.blurhash)
    : null;
  const lqipDataUrl = actualFile?.tiny_data_uri || blurHashDataUrl;

  // IntersectionObserver with 600px rootMargin so loading begins before entering viewport
  useEffect(() => {
    if (isPriority || inView) return;

    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry.isIntersecting) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "600px" }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [isPriority, inView]);

  // Load image when in view
  useEffect(() => {
    if (!inView || !id) return;

    // Check if already in memory LRU cache
    const cached = thumbnailCache.get(id);
    if (cached) {
      setImageSrc(cached);
      setIsDecoded(true);
      setStatus("ready");
      return;
    }

    // Determine target size with network quality downshifting
    const targetSize = networkQuality.getThumbnailSize(size);
    const token = getToken();
    if (!token) return;
    const tokenParam = `&token=${encodeURIComponent(token)}`;
    const url = `/api/files/${id}/thumbnail?size=${targetSize}${tokenParam}`;

    let isCancelled = false;
    let timerId = null;
    const priority = isPriority ? 10 : 1;

    setStatus((prev) => (prev === "failed" ? "loading" : prev));

    imageLoaderQueue
      .enqueue(id, url, priority)
      .then(async (src) => {
        if (!isCancelled) {
          try {
            const img = new Image();
            img.src = src;
            if ("decode" in img) {
              await img.decode();
            }
          } catch {
            // Decoding failed or aborted, proceed with src
          }
          if (!isCancelled) {
            setImageSrc(src);
            setIsDecoded(true);
            setStatus("ready");
          }
        }
      })
      .catch((err) => {
        if (isCancelled || err?.name === "AbortError") return;

        if (err?.status === 202) {
          if (retryAttempt >= 6) {
            // Stop spinning after ~45s of pending retries; user can click Retry or SSE will swap when ready
            setStatus("failed");
            return;
          }
          // HTTP 202 Accepted: backend is generating derived thumbnail
          setStatus("pending");
          const delay = Math.min(15000, (err.retryAfter || 2500) * Math.pow(1.5, retryAttempt));
          timerId = setTimeout(() => {
            if (!isCancelled) {
              setRetryAttempt((prev) => prev + 1);
            }
          }, delay);
        } else {
          // Failed (404, 500, or network error)
          console.warn(`[OptimizedImage] Failed to load thumbnail for file ${id}:`, err);
          setStatus("failed");
        }
      });

    return () => {
      isCancelled = true;
      if (timerId) clearTimeout(timerId);
      imageLoaderQueue.cancel(id);
    };
  }, [inView, id, size, isPriority, retryAttempt]);

  // Instant swap on server-sent thumbnail.ready event
  useEffect(() => {
    if (!id || typeof window === "undefined") return;

    const handleThumbReady = (e) => {
      if (e.detail?.file_id === id) {
        const targetSize = networkQuality.getThumbnailSize(size);
        const token = getToken();
        if (!token) return;
        const tokenParam = `&token=${encodeURIComponent(token)}`;
        const url = `/api/files/${id}/thumbnail?size=${targetSize}${tokenParam}`;

        imageLoaderQueue
          .enqueue(id, url, 10)
          .then((src) => {
            setImageSrc(src);
            setIsDecoded(true);
            setStatus("ready");
          })
          .catch(() => {});
      }
    };

    window.addEventListener("tv:thumbnail-ready", handleThumbReady);
    return () => window.removeEventListener("tv:thumbnail-ready", handleThumbReady);
  }, [id, size]);

  const handleManualRetry = useCallback((e) => {
    e?.stopPropagation?.();
    setStatus("loading");
    setRetryAttempt((prev) => prev + 1);
  }, []);

  return (
    <div
      ref={containerRef}
      onClick={onClick}
      style={{
        aspectRatio,
        backgroundColor: dominantColor,
      }}
      className={`relative overflow-hidden select-none contain-paint ${className}`}
    >
      {/* Inline LQIP (tiny_data_uri or BlurHash) for instant < 50ms first paint */}
      {lqipDataUrl && (
        <img
          src={lqipDataUrl}
          alt=""
          aria-hidden="true"
          className={`absolute inset-0 w-full h-full object-cover filter blur-[2px] scale-105 transition-opacity duration-200 pointer-events-none ${
            status === "ready" && isDecoded ? "opacity-0" : "opacity-100"
          }`}
        />
      )}

      {/* Subtle Shimmer when in loading state and without any LQIP */}
      {status === "loading" && !lqipDataUrl && (
        <div className="absolute inset-0 bg-gradient-to-r from-transparent via-sheet/20 to-transparent animate-pulse" />
      )}

      {/* Decoded Ready Image fading in smoothly with opacity only */}
      {imageSrc && status === "ready" && (
        <img
          src={imageSrc}
          alt={alt || actualFile?.name || ""}
          loading={isPriority ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={isPriority ? "high" : "auto"}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-200 ${
            isDecoded ? "opacity-100" : "opacity-0"
          }`}
        />
      )}

      {/* Pending State (HTTP 202): quiet indicator over dominant color or LQIP */}
      {status === "pending" && !lqipDataUrl && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-2 bg-fog/70 backdrop-blur-[1px] text-slate text-center pointer-events-none">
          <Loader2 className="w-4 h-4 animate-spin text-slate/70 mb-1" />
          <span className="text-[10px] font-medium text-slate">
            Preparing preview...
          </span>
        </div>
      )}

      {/* Failed State: FileTypeIcon + Single "Retry" button (using span to prevent invalid nested buttons) */}
      {status === "failed" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-2 bg-fog/80 text-slate">
          <FileTypeIcon
            mimeType={actualFile?.mime_type}
            isFolder={false}
            className="w-6 h-6 mb-1 text-slate/60"
          />
          <span
            role="button"
            tabIndex={0}
            onClick={handleManualRetry}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleManualRetry(e);
              }
            }}
            className="flex items-center gap-1 px-1.5 py-0.5 mt-1 text-[10px] bg-sheet hover:bg-rule/30 text-ink rounded border border-rule transition-colors cursor-pointer"
            title="Retry loading thumbnail"
          >
            <RefreshCw className="w-2.5 h-2.5" />
            <span>Retry</span>
          </span>
        </div>
      )}
    </div>
  );
}
