# Bug 1 Diagnosis: Missing Video Thumbnails and Thumbnail 404s

**Date**: 2026-12-05
**Environment**: Windows 11, Python 3.13.7 (`d:\tgdrive\backend\venv\Scripts\python.exe`)

---

## 1. Environment & `ffmpeg` Check (inside backend Python process)

Command run via `d:\tgdrive\backend\venv\Scripts\python.exe`:

```text
which ffmpeg: C:\Users\admin\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffmpeg.EXE
which ffprobe: C:\Users\admin\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.0.2-full_build\bin\ffprobe.EXE
ffmpeg -version rc=0: ['ffmpeg version 9.0.2-full_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers', 'built with gcc 16.2.0 (Rev3, Built by MSYS2 project)']
ffprobe -version rc=0: ['ffprobe version 9.0.2-full_build-www.gyan.dev Copyright (c) 2007-2026 the FFmpeg developers', 'built with gcc 16.2.0 (Rev3, Built by MSYS2 project)']
```

Gaps found in backend configuration/health:
- `backend/app/config.py` has **no** `FFMPEG_PATH` setting.
- `backend/app/main.py` has **no** startup check logging capability warnings (`ffmpeg`, `pillow`, `heif`, `pdf`), and `GET /health` only returns `{"status": "ok"}`.

---

## 2. Database Audit Across Real Library Videos (`televault.db`)

Aggregate status across all non-deleted videos (`category = 'video' OR mime_type LIKE 'video/%'`):

| Source | `thumbnail_status` | `has_thumbnail` | Count |
|---|---|---:|---:|
| `imported` | `failed` | `0` | **42** |
| `imported` | `ready` | `1` | 15 |
| `uploaded` | `failed` | `0` | **1** |
| `uploaded` | `ready` | `1` | 20 |

Sample of 30 recent videos from `televault.db`:

| File ID | Name | Source | MIME | Size (B) | `thumbnail_status` | Attempts | `last_error` | Derived on Disk | TG Msg / Doc |
|---|---|---|---|---:|---|---:|---|---|---|
| `e69aef77-fb19-442d-a10b-cb3e47f4aea3` | `VID20261115175217.mp4` | uploaded | `video/mp4` | 143168659 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=957, doc=None |
| `3e14c40e-3987-47de-bed8-4d25965e5082` | `VID20261116071927.mp4` | uploaded | `video/mp4` | 128917197 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=928, doc=None |
| `e7cd255d-60ed-4dfd-94af-415d8d0d0e01` | `VID-20261118-WA0014.mp4` | uploaded | `video/mp4` | 51301 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=919, doc=None |
| `49cd453b-655c-40af-b7a4-f158f106b77b` | `VID-20261118-WA0015.mp4` | uploaded | `video/mp4` | 238895 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=918, doc=None |
| `df0800cd-8eeb-469d-928d-ffa85a1283e1` | `VID-20261118-WA0017.mp4` | uploaded | `video/mp4` | 25630 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=917, doc=None |
| `2c2ec421-a0a6-4073-a1ff-a1e9008b2156` | `VID-20261118-WA0018.mp4` | uploaded | `video/mp4` | 15508 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=916, doc=None |
| `7acb5e73-381e-456e-8f08-f4a3dce4658e` | `VID-20261118-WA0021.mp4` | uploaded | `video/mp4` | 11184921 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=913, doc=None |
| `546c58a9-5aa6-4d02-9fe3-61d187998110` | `VID-20261120-WA0001.mp4` | uploaded | `video/mp4` | 35844 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=908, doc=None |
| `b68f2b02-15a1-4fc7-8504-0dcaf1d9dc99` | `VID-20261120-WA0002.mp4` | uploaded | `video/mp4` | 21821 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=907, doc=None |
| `f494fdd5-df37-4768-a8ed-542bb8bd1972` | `VID-20261126-WA0007.mp4` | uploaded | `video/mp4` | 20717 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=881, doc=None |
| `c163358c-4005-4748-a6e6-f74f7e2f78d6` | `VID-20261126-WA0008.mp4` | uploaded | `video/mp4` | 47466 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=880, doc=None |
| `d51ff9ac-6d6d-41d4-bfa4-5ab9a457c1b2` | `VID-20261126-WA0009.mp4` | uploaded | `video/mp4` | 9388 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=879, doc=None |
| `b76cfe32-834c-4124-a9aa-bea43df725a4` | `VID-20261126-WA0011.mp4` | uploaded | `video/mp4` | 25997 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=878, doc=None |
| `3902e19c-1e15-4969-b189-eee10043e8b5` | `Snapchat-2038602392.mp4` | uploaded | `video/mp4` | 11316449 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=863, doc=None |
| `90895292-a702-49d9-8af7-12025779fb88` | `Snax-Gaming-shock-SnapYT.App.mp4` | uploaded | `video/mp4` | 12645250 | `ready` | 0 | `None` | tiny,sm,md,preview | msg=784, doc=None |
| `c3335860-8a2a-4823-957c-2a01ca602b94` | `Video 2026-09-06 09-27-17.mp4` | imported | `video/mp4` | 7913932 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=756, doc=6118453836848833258 |
| `d0a91974-c420-419f-b268-f37d56c79623` | `VID_20260720_140639_1.mp4` | imported | `video/mp4` | 2396568 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=720, doc=6264700767517549667 |
| `5968e79a-900a-4c6d-89f8-a3ebfa73e7e0` | `same_to_same_motion_cantrol_ka.mp4` | imported | `video/mp4` | 2883700 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=719, doc=6264700767517549594 |
| `054d42d1-3ea1-4a41-b3b6-3925caeb620f` | `VID_20260720_111155.mp4` | imported | `video/mp4` | 77572014 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=715, doc=6264700767517549497 |
| `9c7b9b18-09de-4f7b-bc7a-beef05a4ce62` | `Video Project 12.mp4` | imported | `video/mp4` | 53740429 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=680, doc=6323594802189310629 |
| `4a0e97c2-f123-40fa-89f2-2a19a591cd6b` | `1_7_cvfotbte878c73e3s4ig_1744790088793_video.mp4` | imported | `video/mp4` | 3917131 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=674, doc=6062363114446263277 |
| `6aeaca04-4acf-4f90-aa4b-1db640494581` | `1_7_cvjnc4de878c73el4iv0_1744790077608_video.mp4` | imported | `video/mp4` | 1350628 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=675, doc=6062363114446263278 |
| `be395ee0-e352-4561-bb94-030030d0d2cc` | `1_7_cvi0ij5e878c73a53h0g_1744790055552_video.mp4` | imported | `video/mp4` | 24610226 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=676, doc=6062363114446263279 |
| `b3da71e5-621a-4f87-9fb1-4cd0ee10797d` | `1_7_cvoaalde878c73dml9s0_1744790047128_video.mp4` | imported | `video/mp4` | 9743673 | **`failed`** | **5** | **`None`** | **`[]` (none)** | msg=677, doc=6062363114446263280 |

---

## 3. Exact 404 URLs Observed & Requesting Clients

Both Web and Mobile hit the thumbnail endpoint directly while scrolling Photos / Videos:
- **Web (`OptimizedImage` in `frontend/src/components/optimized-image.jsx` line 115 & `useThumbnail.js` line 182)**:
  - `GET /api/files/c3335860-8a2a-4823-957c-2a01ca602b94/thumbnail?size=sm` -> **HTTP 404**
  - `GET /api/files/054d42d1-3ea1-4a41-b3b6-3925caeb620f/thumbnail?size=sm` -> **HTTP 404**
- **Web Video Lightbox (`PreviewOverlay.jsx`)**:
  - `GET /api/files/{id}/thumbnail?size=md` -> **HTTP 404**
- **Mobile (`PhotosScreen.kt` line 266 via Coil `AsyncImage`)**:
  - `GET /api/files/c3335860-8a2a-4823-957c-2a01ca602b94/thumbnail?size=md` -> **HTTP 404**
  - `GET /api/files/054d42d1-3ea1-4a41-b3b6-3925caeb620f/thumbnail?size=md` -> **HTTP 404**

---

## 4. Root Causes Found

1. **Thumbnail endpoint explicitly returns `404` for existing videos (`backend/app/routers/files.py` line 557)**:
   `GET /{file_id}/thumbnail` returns `404` whenever `(f_status == "ready" and not f_has_thumb)` or `(f_status == "failed" and f_attempts >= 5)`. Any failed or missing-derived video permanently emits HTTP `404` on every scroll.
2. **Worker silently erases failure errors (`thumbnail_generator.py` line 226 + `thumbnail_worker.py` line 352)**:
   `generate_thumbnails()` caught extraction failures and *returned* `{"has_thumbnail": False, "thumbnail_status": "failed", "thumbnail_last_error": ...}` instead of raising. `process_telegram_file_thumbnails()` saw `success = True` and cleared `f.thumbnail_last_error = None` and `f.thumbnail_next_retry_at = None`, explaining why all 42 failed videos have `attempts = 5` and `err = None`!
3. **`moov` atom at the end of MP4/MOV (`thumbnail_worker.py` lines 278–292)**:
   For videos without `msg.document.thumbs`, the worker only downloads the first `3 MB` (`video_head.mp4`) and immediately runs `ffmpeg -ss 1 -i video_head.mp4`. Any camera/phone MP4 or MOV whose `moov` atom sits at the end fails cleanly with `moov atom not found`; tail/full fallback was never attempted, and stream rotation metadata was not extracted/applied.
4. **No rotation / full metadata on extracted video frames (`thumbnail_generator.py` lines 78–126)**:
   Only duration was probed; `width`, `height`, and rotation tags (`displaymatrix` / `rotate` tag) were ignored, leaving portrait videos un-normalized.
5. **Upload & Backfill gaps (`uploads.py`, `Android`, `thumbnail_worker.py`)**:
   - Mobile uploads (`DriveRepository.kt` / `PhotoBackupWorker.kt`) did not generate and upload an instant on-device frame (`POST /files/{id}/thumbnail`).
   - `run_backfill_job` had no dry-run count (`"N videos need thumbnails"`), no video-specific SSE progress summary, and retry delays were `20s..320s` instead of `1h, 6h, 24h` schedule.
6. **Web `useThumbnail.js` & `OptimizedImage` client behavior**:
   `useThumbnail.js` line 188 fell back to `/api/files/{id}/download` on *any* non-200 status (including 202 and 404), attempting to fetch multi-megabyte videos into `<img>` blobs. Mobile `PhotosScreen.kt` passed raw URL to Coil without distinguishing `202` pending vs `failed` with Retry action.
