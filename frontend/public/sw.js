/**
 * TeleVault Native Service Worker
 *
 * Strategies:
 * 1. Thumbnails & Media Previews (/api/files/.../thumbnail):
 *    -> Cache-First (with LRU eviction capped at 2,000 items)
 *    -> Subsequent visits load 100% offline & instant (0 network bytes)
 * 2. API Metadata JSON (/api/folders, /api/files, /api/photos, etc.):
 *    -> Network-First with 2.5s fallback to cached JSON
 * 3. App Shell & Static Assets:
 *    -> Stale-While-Revalidate
 * 4. Cache Purge:
 *    -> Listens to 'CLEAR_CACHE' message to purge caches on logout
 */

const CACHE_VERSION = "v1.2.1";
const THUMBNAIL_CACHE = `tv-thumbnails-${CACHE_VERSION}`;
const API_CACHE = `tv-api-metadata-${CACHE_VERSION}`;
const SHELL_CACHE = `tv-app-shell-${CACHE_VERSION}`;
const MAX_THUMBNAIL_ENTRIES = 2000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => {
      return cache.addAll(["/", "/index.html", "/favicon.ico"]).catch(() => {});
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (
            key !== THUMBNAIL_CACHE &&
            key !== API_CACHE &&
            key !== SHELL_CACHE &&
            key.startsWith("tv-")
          ) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// Helper for LRU trimming of thumbnail cache
async function trimCache(cacheName, maxItems) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length > maxItems) {
      // Delete oldest 10%
      const deleteCount = Math.ceil(keys.length - maxItems + maxItems * 0.1);
      for (let i = 0; i < deleteCount; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch {
    // Ignore cache trimming errors
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Only handle GET requests
  if (event.request.method !== "GET") return;

  // 1. Thumbnail Requests: Cache-First
  if (url.pathname.includes("/thumbnail") || url.pathname.match(/\/api\/files\/.*\/thumbnail/)) {
    event.respondWith(
      caches.open(THUMBNAIL_CACHE).then(async (cache) => {
        const cached = await cache.match(event.request);
        if (cached) {
          return cached;
        }

        try {
          const response = await fetch(event.request);
          if (response && response.status === 200) {
            cache.put(event.request, response.clone());
            // Periodic LRU check (non-blocking)
            trimCache(THUMBNAIL_CACHE, MAX_THUMBNAIL_ENTRIES);
          }
          return response;
        } catch {
          // If offline and not in cache, fallback
          return new Response("", { status: 504, statusText: "Offline" });
        }
      })
    );
    return;
  }

  // 2. API Metadata (Folders, Files, Photos): Network-First with Timeout
  if (
    url.pathname.startsWith("/api/folders") ||
    url.pathname.startsWith("/api/files") ||
    url.pathname.startsWith("/api/photos") ||
    url.pathname.startsWith("/api/recent") ||
    url.pathname.startsWith("/api/favorites")
  ) {
    event.respondWith(
      caches.open(API_CACHE).then(async (cache) => {
        const fetchPromise = fetch(event.request)
          .then((networkResponse) => {
            if (networkResponse && networkResponse.status === 200) {
              cache.put(event.request, networkResponse.clone());
            }
            return networkResponse;
          })
          .catch(async () => {
            const cached = await cache.match(event.request);
            if (cached) return cached;
            return new Response(JSON.stringify({ error: "Offline" }), {
              status: 503,
              headers: { "Content-Type": "application/json" },
            });
          });

        // 2.5s network timeout before serving stale cache
        const timeoutPromise = new Promise((resolve) =>
          setTimeout(async () => {
            const cached = await cache.match(event.request);
            if (cached) resolve(cached);
          }, 2500)
        );

        return Promise.race([fetchPromise, timeoutPromise]);
      })
    );
    return;
  }

  // 3. Built Static Assets only (skip Vite dev /src/ modules): Stale-While-Revalidate
  if (
    url.pathname.startsWith("/assets/") ||
    (!url.pathname.startsWith("/src/") &&
      !url.pathname.startsWith("/@") &&
      (url.pathname.endsWith(".css") || url.pathname.endsWith(".woff2")))
  ) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const fetchPromise = fetch(event.request).then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            caches.open(SHELL_CACHE).then((cache) => cache.put(event.request, networkResponse));
          }
          return networkResponse;
        });
        return cached || fetchPromise;
      })
    );
    return;
  }
});

// Purge cache when user logs out
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_CACHE") {
    caches.delete(THUMBNAIL_CACHE);
    caches.delete(API_CACHE);
  }
});
