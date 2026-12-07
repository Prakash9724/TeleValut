import { useEffect, useRef, useState } from "react";
import { authApi, getToken } from "../../lib/api";
import { perf } from "../../lib/perf";

let loadedThumbnailsInBatch = 0;
let batchStartMark = null;

/**
 * LRU Cache for media Blob URLs.
 * Tracks access order and revokes evicted object URLs to prevent browser memory leaks.
 */
export class LruBlobCache {
  constructor(maxSize = 200) {
    this.maxSize = maxSize;
    this.cache = new Map(); // key -> { blobUrl, size, accessedAt }
  }

  get(key) {
    if (!this.cache.has(key)) return null;
    const item = this.cache.get(key);
    // Refresh access order in Map
    this.cache.delete(key);
    item.accessedAt = Date.now();
    this.cache.set(key, item);
    return item.blobUrl;
  }

  set(key, blobUrl, size = 0) {
    if (this.cache.has(key)) {
      const existing = this.cache.get(key);
      if (existing.blobUrl !== blobUrl) {
        URL.revokeObjectURL(existing.blobUrl);
      }
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      // Evict oldest item (first key in Map)
      const oldestKey = this.cache.keys().next().value;
      const oldest = this.cache.get(oldestKey);
      if (oldest?.blobUrl) {
        try {
          URL.revokeObjectURL(oldest.blobUrl);
        } catch {
          // ignore
        }
      }
      this.cache.delete(oldestKey);
    }
    this.cache.set(key, { blobUrl, size, accessedAt: Date.now() });
  }

  has(key) {
    return this.cache.has(key);
  }

  delete(key) {
    if (this.cache.has(key)) {
      const item = this.cache.get(key);
      if (item?.blobUrl) {
        try {
          URL.revokeObjectURL(item.blobUrl);
        } catch {
          // ignore
        }
      }
      this.cache.delete(key);
    }
  }

  clear() {
    for (const item of this.cache.values()) {
      if (item?.blobUrl) {
        try {
          URL.revokeObjectURL(item.blobUrl);
        } catch {
          // ignore
        }
      }
    }
    this.cache.clear();
  }

  size() {
    return this.cache.size;
  }
}

export const thumbnailCache = new LruBlobCache(250);

/**
 * Preload a thumbnail or media into the LRU cache in the background.
 */
export async function preloadThumbnail(fileId, size = "sm") {
  if (!fileId || thumbnailCache.has(fileId)) return thumbnailCache.get(fileId);

  const token = authApi.getToken();
  if (!token) return null;
  try {
    const res = await fetch(`/api/files/${fileId}/thumbnail?size=${size}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      // Fallback
      const fb = await fetch(`/api/files/${fileId}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!fb.ok) return null;
      const b = await fb.blob();
      const u = URL.createObjectURL(b);
      thumbnailCache.set(fileId, u, b.size);
      return u;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    thumbnailCache.set(fileId, url, blob.size);
    return url;
  } catch {
    return null;
  }
}

/**
 * useThumbnail Hook
 * Provides cached Blob URL for a file thumbnail/image with abort-on-unmount
 * and exponential backoff retry.
 */
export function useThumbnail(file, options = {}) {
  const { enabled = true, maxRetries = 2, baseDelay = 500 } = options;
  const fileId = typeof file === "string" ? file : file?.id;
  const mimeType = typeof file === "object" ? file?.mime_type : "";

  const isMedia = !mimeType || mimeType.startsWith("image/") || mimeType.startsWith("video/");

  const [blobUrl, setBlobUrl] = useState(() => (fileId ? thumbnailCache.get(fileId) : null));
  const [isLoading, setIsLoading] = useState(() => (enabled && fileId && isMedia ? !thumbnailCache.has(fileId) : false));
  const [error, setError] = useState(null);
  const [retryCount, setRetryCount] = useState(0);

  const abortControllerRef = useRef(null);

  const retry = () => {
    setRetryCount((c) => c + 1);
    setError(null);
  };

  useEffect(() => {
    if (!enabled || !fileId || !isMedia) {
      setIsLoading(false);
      return;
    }

    // Check if already in LRU memory cache
    const cached = thumbnailCache.get(fileId);
    if (cached) {
      setBlobUrl(cached);
      setIsLoading(false);
      setError(null);
      return;
    }

    setIsLoading(true);
    setError(null);

    abortControllerRef.current = new AbortController();
    const { signal } = abortControllerRef.current;

    let attempt = 0;
    let isCancelled = false;

    async function loadWithBackoff() {
      if (loadedThumbnailsInBatch === 0) {
        batchStartMark = Date.now();
      }

      while (attempt <= maxRetries && !isCancelled) {
        try {
          const token = authApi.getToken();
          if (!token) {
            if (!isCancelled) setIsLoading(false);
            return;
          }
          const t0 = performance.now();
          let res = await fetch(`/api/files/${fileId}/thumbnail?size=sm`, {
            signal,
            headers: { Authorization: `Bearer ${token}` },
          });

          if (res.status === 202) {
            throw Object.assign(new Error("Thumbnail pending"), { status: 202 });
          }
          if (res.status === 204 || res.headers.get("x-thumb-status") === "failed") {
            if (!isCancelled) {
              setIsLoading(false);
              setError("Thumbnail unavailable");
            }
            return;
          }
          // Only fall back to /download for images (never download whole multi-hundred MB videos for a poster)
          if (!res.ok && mimeType && mimeType.startsWith("image/")) {
            res = await fetch(`/api/files/${fileId}/download`, {
              signal,
              headers: { Authorization: `Bearer ${token}` },
            });
          }

          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }

          const blob = await res.blob();
          const fetchDur = performance.now() - t0;
          perf.recordMetric("sm-thumbnail-fetch", fetchDur);

          if (isCancelled) return;

          const url = URL.createObjectURL(blob);
          thumbnailCache.set(fileId, url, blob.size);

          loadedThumbnailsInBatch++;
          if (loadedThumbnailsInBatch === 24 && batchStartMark) {
            const batchDur = Date.now() - batchStartMark;
            perf.recordMetric("thumbnails-24-loaded", batchDur);
          }

          setBlobUrl(url);
          setIsLoading(false);
          setError(null);
          return;
        } catch (err) {
          if (err.name === "AbortError" || isCancelled) {
            return;
          }
          attempt++;
          if (attempt > maxRetries) {
            if (!isCancelled) {
              setError(err);
              setIsLoading(false);
            }
            return;
          }
          // Exponential backoff delay
          const delay = baseDelay * Math.pow(2, attempt - 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    }

    loadWithBackoff();

    return () => {
      isCancelled = true;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, [fileId, enabled, isMedia, retryCount, maxRetries, baseDelay]);

  return {
    blobUrl,
    isLoading,
    error,
    retry,
  };
}

