# File Categories & Filtering Diagnosis (`Task P2`)

## 1. Root Cause Summary
1. **Broken Plural/Singular Filter Mismatch (`GET /api/photos`)**:
   - Mobile (`TeleVaultApi.getPhotos`) sent `?media_type=photo` / `?media_type=video` (singular), while `backend/app/routers/files.py` (`list_photos`, lines 307–312) checked `media_type == "photos"` and `media_type == "videos"` (plural).
   - Every singular filter fell straight into the `else:` branch (`image/% OR video/%`), causing the **"Photos"** tab to return **both photos and videos** and the **"Videos"** tab to return **both photos and videos**.
2. **No Canonical Stored Category/Subtype (`files` Table)**:
   - `files` has no `category` or `subtype` column. Five separate code paths re-guessed file kind inconsistently:
     - `files.py` (`list_files`, `list_photos`): naive `mime_type.like("image/%")` / `like("video/%")` only — fails on `application/octet-stream`, empty MIME, `.heic`, `.dng`/`.cr2`/`.nef`/`.arw`, `.mkv`, or Telegram video documents lacking a `video/*` MIME.
     - `import_manager.py` (`_categorize_message`): inspects `DocumentAttributeVideo`/`DocumentAttributeAudio` during channel import, discards the detected category, groups `round_message` video notes under `"voice_notes"`, and writes `mime_type` only (often leaving imported `.htm`, `.prfpset`, or video documents as `application/octet-stream`, and `.jpg` files with `image/png`).
     - `search.py` & `stats.py` (`categorize_file_type`): classifies into `images`/`videos`/`audio`/`documents`/`archives`/`other` using a partial extension list (misses `.apk` as `archive`, misses code extensions, has no `subtype`, does not read Telegram attributes or magic bytes).
     - `frontend/src/lib/features.js` (`categorizeFile`) & `FileTypeIcon.jsx` (`getFileCategory`): independent client-side rules returning different strings (`images` vs `image`, `pdf`, `spreadsheet`, `generic`, etc.).
3. **Client-Side Filtering, Stale In-Flight Requests & Missing Counts**:
   - **Web (`Photos.jsx`)**: `"Favorites"` filter requests `mediaType: "all"` (`limit=200`) and filters client-side (`favoritesStore.getIds()`), missing items beyond the first 200; lacks `category-counts` tab badges, lacks per-tab scroll position preservation, and lacks GIF/RAW badges.
   - **Mobile (`MainViewModel.kt`, `PhotosScreen.kt`)**: `loadPhotos` did not cancel in-flight coroutine `Job`s when switching filters quickly, risked stale responses overwriting newer tabs, lacked per-tab scroll position & counts, and sent singular `media_type=photo|video`.

---

## 2. Real Library Audit (`backend/televault.db`)

Querying all **858** active (`deleted_at IS NULL AND is_locked = 0`) files in `televault.db`:

### Count Comparison: Naive MIME Prefix vs Canonical Categories

| Category | Old Backend (`mime_type` prefix only) | Canonical Classifier Target | Difference |
|---|---:|---:|---:|
| `photo` | 561 | 561 | 0 (11 `.jpg` files have mismatched `image/png` MIME) |
| `video` | 78 | 78 | 0 |
| `audio` | 0 *(dumped in `other`)* | 2 | **+2** |
| `document` | 0 *(dumped in `other`)* | 172 | **+172** (includes `.htm` with `application/octet-stream`, `.pdf`, `.docx`, `.pptx`, `.py`, `.java`, `.xml`, `.json`) |
| `archive` | 0 *(dumped in `other`)* | 34 | **+34** (`.zip`, `.rar`, `.gz`, `.apk`) |
| `other` | 219 | 11 | **-208** |

**Total misclassified or tricky records in `televault.db`: 215 / 858 (25.1%)**.

### Sample of 20 Misclassified / Tricky Real Records from `televault.db`

| ID | File Name | Stored `mime_type` | Old Classification | Canonical Category / Subtype |
|---|---|---|---|---|
| `608d5662...` | `javscript_validation_form.htm` | `application/octet-stream` | `other` | `document` / `text` |
| `cc8d2873...` | `Cloudstream-v4.9.1.apk` | `application/vnd.android.package-archive` | `other` | `archive` / `apk` |
| `5deaae9a...` | `drive-download-20221216T085852Z-001.zip` | `application/zip` | `other` | `archive` / `other` |
| `c573bae2...` | `Spidy Shake Pack.rar` | `application/rar` | `other` | `archive` / `other` |
| `e6fd47a7...` | `Ek_villian_return_..._Status.mp3` | `audio/mpeg` | `other` | `audio` / `other` |
| `fa83b900...` | `AUD-20240404-WA0002.mp3` | `audio/mpeg` | `other` | `audio` / `other` |
| `a2407e1e...` | `Presentation1.pptx` | `application/vnd.openxmlformats-officedocument.presentationml.presentation` | `other` | `document` / `powerpoint` |
| `0098c761...` | `Practical 4 of wd.docx` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | `other` | `document` / `word` |
| `9137191a...` | `GICSA POM Unit 1.pdf` | `application/pdf` | `other` | `document` / `pdf` |
| `19001079...` | `p4.py` | `text/x-python` | `other` | `document` / `code` |
| `639b5263...` | `smart-stock-management.products.json` | `application/json` | `other` | `document` / `code` |
| `7b4456cb...` | `God Of War III.CT.xml` | `text/xml` | `other` | `document` / `code` |
| `f6448372...` | `MAHI MAHI OO By RANDOM XML 😼.xml` | `application/xml` | `other` | `document` / `code` |
| `228154c6...` | `2005.wrt` | `text/plain` | `other` | `document` / `text` |
| `71e1eb87...` | `100 TRANSITIONS - UNKNOWN Edits.prfpset` | `application/octet-stream` | `other` | `other` / `other` |
| `65a43403...` | `Twixtor7AE-7.5.4-windows-installer.exe` | `application/octet-stream` | `other` | `other` / `other` |
| `aa907e56...` | `jre-8u381-windows-x64.exe` | `application/octet-stream` | `other` | `other` / `other` |
| `5d869b8a...` | `jdk-20_windows-x64_bin.exe` | `application/octet-stream` | `other` | `other` / `other` |
| `b69dc8fc...` | `streamgoat-windows-9.0.1.msi` | `application/octet-stream` | `other` | `other` / `other` |
| `f88b1bc0...` | `Photo 2023-12-28 14-04-18.jpg` | `image/png` *(ext `.jpg`, MIME mismatch)* | `photo` | `photo` / `photo` |

*(Plus common tricky cases handled by the canonical classifier: videos sent as Telegram documents with `application/octet-stream` + `DocumentAttributeVideo`, round `video_note` messages, voice notes (`DocumentAttributeAudio(voice=True)`), `.gif` animations, `.heic`/`.heif`, camera RAW `.dng`/`.cr2`/`.nef`/`.arw`, `.svg` vectors, and screen recordings.)*
