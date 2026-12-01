# TeleVault Thumbnail Subsystem Diagnosis & Root Cause Analysis

**Date**: 2026-11-21  
**Tooling**: `scripts/diagnose_thumbnails.py`, Playwright (`frontend/e2e/diagnose-photos.spec.js`), SQLite WAL inspection  
**Dataset**: 555 files (551 imported, 4 uploaded; images, videos, documents)  

---

## 1. Diagnostic Summary Table

A sample of 30 files across uploaded and imported sources, spanning photos, videos, and documents, was tested against `GET /files/{id}/thumbnail?size=sm` using valid frontend user authentication (`Authorization: Bearer <jwt>` and `?token=<jwt>`):

| Metric | Measured Value | Notes |
| :--- | :--- | :--- |
| **Total Files in DB** | 555 | 551 imported, 4 uploaded |
| **DB Thumbnail Statuses** | `ready`: 537, `failed`: 18, `pending`: 0 | Backfill completed 537 files |
| **HTTP Responses Sample (30 files)** | 25x `200 OK`, 5x `202 Accepted` | 202 returned on files without disk thumbs |
| **Thumbnail Response Latency** | **Min: 17.1 ms, Avg: 83.6 ms, Max: 390.1 ms** | Endpoint never blocks; responds in < 100 ms |
| **Authentication Enforcement** | Valid Header / Query Token: `200`/`202` \| No Auth: `401 Unauthorized` | Bare `<img>` tags without `?token=` fail |

---

## 2. Suspects Investigation (Evidence-First)

### Suspect 1: Requests returning 401/403 (img tag cannot send Authorization)
- **Status**: **YES for raw `<img>` tags; NO for `OptimizedImage`**
- **Evidence**:
  - `GET /files/{id}/thumbnail?size=sm` without headers returns `HTTP 401 Unauthorized`.
  - Frontend `OptimizedImage` correctly appends `&token=${token}` and uses `fetch()` with `Authorization: Bearer ${token}`.
  - If a user opens raw image URLs or if local storage token is invalid, 401 occurs.

### Suspect 2: Requests returning 404 or wrong size/URL
- **Status**: **YES - Flawed 202 status return for non-thumbnail files**
- **Evidence**:
  - For files with `has_thumbnail = False` (e.g. PDFs, RAR/ZIP archives) whose DB status is `ready`, `get_thumbnail_path()` returns `None`.
  - The endpoint falls through to returning `HTTP 202 Accepted` instead of `HTTP 404 Not Found`.
  - Because `thumbnail_status == "ready"`, no background worker is ever scheduled, causing frontend `OptimizedImage` to retry 202 in an infinite backoff loop.

### Suspect 3: Requests hanging for seconds
- **Status**: **NO for `GET /files/{id}/thumbnail`; YES for worker downloading original files from Telegram**
- **Evidence**:
  - The API endpoint latencies average **83.6 ms** (never blocking on Telegram or DB session).
  - However, in `thumbnail_worker.py`: when extracting photo thumbnails, the worker was calling `client.download_media(msg)` which downloaded the **entire original photo** (often 5MB - 20MB) rather than downloading the small thumbnail `PhotoSize` from `msg.photo.sizes` (~20KB - 50KB). This caused worker throughput to choke and time out.

### Suspect 4: thumbnail_status stuck at pending/processing/failed
- **Status**: **YES (18 files failed; earlier QueuePool deadlock left 551 pending)**
- **Evidence**:
  - 18 video/document files failed thumbnail extraction due to ffmpeg format incompatibility or corrupt media in Telegram.
  - Exponential backoff is now active (`thumbnail_next_retry_at`), but failed items need auto-fallback to `FileTypeIcon`.

### Suspect 5: Missing derived files on disk even when thumbnail_status is 'ready'
- **Status**: **YES (Confirmed empirically)**
- **Evidence**:
  - `diagnose_thumbnails.py` found non-image files like `Pal-anuj-kumar-Salim.pdf`, `COLLAGE MATERIAL.rar`, and `Chandravanshi_Saurab.pdf` have `thumbnail_status = 'ready'` in DB, but `disk = none`.
  - Endpoint returned `202 Accepted` continuously instead of `404 Not Found`.

### Suspect 6: CSP or CORS violations in console
- **Status**: **NO**
- **Evidence**:
  - Playwright test confirmed 0 CSP violations and 0 CORS errors. All API responses carry standard CORS headers (`*`).

### Suspect 7: Blocking CPU work (Pillow/ffmpeg) on main event loop
- **Status**: **NO**
- **Evidence**:
  - `generate_thumbnails` is dispatched via `asyncio.to_thread()`, keeping the asyncio main thread unblocked.
  - Video ffmpeg frame extraction runs in the threadpool with a 15-second subprocess timeout.

### Suspect 8: Frontend never swapping placeholder even after successful 200
- **Status**: **YES (Root Cause of "Empty Light-Grey Box")**
- **Evidence**:
  - In `OptimizedImage`: when a file is in `"pending"` state (due to HTTP 202 retry loop), `blurhash` is `null` in DB, and `dominant_color` defaults to `"var(--tv-fog)"`.
  - The loading shimmer is only displayed when `status === "loading" && !blurHashDataUrl`. In `status === "pending"`, neither the shimmer nor an icon is shown, leaving a static light-grey box.
  - Additionally, when `Photos.jsx` renders density `"comfortable"` or `"compact"`, it requests `size="md"`. If `md.webp` was not yet created, it hung in 202 indefinitely.

---

## 3. Action Plan for Phase 2–6

1. **Step 1: Thumbnail endpoint strict non-blocking contract**:
   - If derived file exists on disk: return `200` with `ETag`, `Cache-Control: private, max-age=31536000, immutable`, and `304` on `If-None-Match`.
   - If `has_thumbnail == False` or file is unsupported document/archive: return `404 Not Found` immediately with `{"detail": "No thumbnail for this file type"}` so frontend stops retrying.
   - If file has thumbnail capability but is not on disk: return `202 Accepted` with headers `X-Thumb-Status: pending`, `Retry-After: 2`, and enqueue with Priority 1 (`USER_PREVIEW`).
2. **Step 2: Fast-path previews from Telegram**:
   - For photos: select matching `PhotoSize` from `msg.photo.sizes` (~320px for sm, ~800px for md) and download only that size (~20KB) via `client.download_media(size_obj)`.
   - For documents/videos: download `msg.document.thumbs` via `client.download_media(msg, thumb=-1)`.
   - Fallback: only download original for images without thumbs (up to 25MB). For videos without thumbs, download first 2MB to extract a frame with ffmpeg.
   - Support HEIC via `pillow_heif`.
3. **Step 3: Instant first paint (LQIP)**:
   - Generate inline `tiny_data_uri` (24-32px WebP data URI base64, ~300-600B) and return in `GET /photos`, `/folders/{id}`, `/files`.
   - Frontend `OptimizedImage` renders the tiny data URI immediately behind the placeholder.
4. **Step 4: Viewport-driven priority queue**:
   - Endpoint `POST /thumbnails/prioritize` accepting visible `file_ids`.
   - Background sweeping of pending/failed files.
5. **Step 5: Server speed & HTTP/2 reverse proxy**:
   - Caddyfile configuration for HTTP/2 multiplexing.
   - Verify performance in `docs/PERFORMANCE_REPORT.md`.
