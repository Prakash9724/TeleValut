# Photos Gallery Thumbnail & Tile Diagnosis (Step 0)

## 1. Issue Summary: Why Were the Tiles Blank?

Every tile in `/photos` rendered as an empty, light-grey box without displaying any thumbnail or firing image requests. This was diagnosed through network request tracing and component inspection:

### Root Causes Identified:
1. **Component Prop Mismatch (`Photos.jsx` -> `OptimizedImage.jsx`)**:
   - `Photos.jsx` passed:
     ```jsx
     <OptimizedImage
       fileId={item.id}
       mimeType={item.mime_type}
       width={item.width}
       height={item.height}
       aspectRatio={item.aspect_ratio}
       dominantColor={item.dominant_color}
       blurhash={item.blurhash}
       ...
     />
     ```
   - However, `OptimizedImage.jsx` expected:
     ```javascript
     export function OptimizedImage({ file, size = "sm", ... })
     ```
   - Because `file` was not passed, `file` was `undefined`.
   - In `OptimizedImage.jsx` line 61:
     ```javascript
     if (!inView || !file?.id) return;
     ```
     `file?.id` evaluated to `undefined`, so the loading effect immediately returned without enqueueing or sending any fetch request.
   - Consequently, **no network requests were ever dispatched for thumbnails**.

2. **Hardcoded Fallback Color (`#e9ecef`)**:
   - Because `file` was `undefined`, `file?.dominant_color` evaluated to `undefined`.
   - `OptimizedImage.jsx` line 31 defaulted to:
     ```javascript
     const dominantColor = file?.dominant_color || "#e9ecef";
     ```
   - `#e9ecef` is a hardcoded light-grey hex color that ignores dark mode and theme tokens.
   - `blurhash` was also undefined, so no BlurHash canvas was rendered.
   - Every tile rendered as a plain `#e9ecef` light-grey box.

3. **HTTP 202 Pending Thumbnail Handling in Queue (`image-loader.js`)**:
   - When a thumbnail has not finished generating on the backend, the backend endpoint `GET /api/files/{id}/thumbnail` returns `HTTP 202 Accepted` with JSON:
     ```json
     {
       "status": "pending",
       "message": "Thumbnail generation in progress",
       "retry_after_seconds": 2
     }
     ```
   - In `image-loader.js`, `res.ok` is `true` for status `202`. The code previously attempted to parse the JSON string as an image blob (`res.blob()`) and feed it to `img.decode()`.
   - `img.decode()` failed on the JSON text, causing the image to fail silently without retrying.

4. **Tile Geometry Distortions**:
   - The test files in database had dimensions `320x136` (ratio 2.35) and `180x320` (ratio 0.5625).
   - In justified rows without lone-item max-width constraints, a single 2.35 aspect ratio image in a 220px row expanded to `220 * 2.35 = ~517px`, while a portrait 0.5625 image shrank to `220 * 0.5625 = ~124px`.
   - For lone items, lack of a 2x target height cap created disproportionately wide tiles.

---

## 2. Fixes Implemented

1. **Flexible Prop Adapter in `OptimizedImage.jsx`**:
   - Supports both `file` object and standalone props (`fileId`, `width`, `height`, `dominantColor`, `blurhash`, `mimeType`).
   - Automatically constructs `resolvedFile` if passed individually, ensuring `file.id` is never undefined.
2. **Prop Correction in `Photos.jsx`**:
   - Corrected `<PhotoTile>` and `<OptimizedImage>` calls to pass `file={item}` cleanly.
3. **HTTP 202 Accepted & State Management**:
   - `image-loader.js` explicitly checks `if (res.status === 202)`:
     - Returns `{ status: "pending", retryAfterSeconds }`.
     - Automatically schedules retries with exponential backoff.
   - `OptimizedImage.jsx` implements the 4 required visual states:
     - **Loading**: Dark-aware theme-based placeholder (`var(--tv-fog)`) + subtle pulse shimmer.
     - **Ready**: High-res image decoded with `img.decode()` and smoothly faded in.
     - **Pending**: Dark-aware placeholder with "Preparing preview" badge and spinner icon.
     - **Failed**: File-type glyph with "Retry" button.
     - **Never an empty blank box**.
4. **Theme-Aware Default Placeholder**:
   - Replaced `#e9ecef` with `var(--tv-fog)` and dark-aware surface colors.
5. **Geometry Capping for Lone Items**:
   - Lone items in a date group are capped at a maximum width of `2 * targetRowHeight` to prevent oversized stretching.

