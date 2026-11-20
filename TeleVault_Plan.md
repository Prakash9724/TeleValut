# TeleVault — Complete Project Plan

Telegram ko storage backend banakar personal cloud storage. Pehle web app, phir Android app with auto-backup. Original quality, free stack.

---

## 1. Goal

- Personal use cloud storage (photos, videos, documents), heavy bulk abuse nahi.
- Files **hamesha "as document"** upload hongi, taaki Telegram compress na kare.
- Web app pehle, Android app (auto-backup) baad me.
- Mobile app seedha Telegram se nahi, **apne backend API** se baat karegi. Web aur mobile ka logic ek hi rahega.

## 2. Tech Stack (sab free)

| Layer | Choice | Kyun |
|---|---|---|
| Frontend | Next.js + Tailwind (shadcn/ui sirf primitives ke liye, default look nahi) | PWA bhi ban sakta hai |
| Backend | Python FastAPI | Async, Telegram libs best Python me |
| Telegram | Telethon (MTProto) | Bade files, streaming, chunking |
| Database | SQLite → PostgreSQL | Free, simple |
| Queue | asyncio worker → baad me Redis + Celery | Pehle simple |
| Hosting | Apna PC / Oracle Cloud free VM + Cloudflare Tunnel | Free HTTPS |
| Mobile | Kotlin + Jetpack Compose + WorkManager | Background auto-backup |

## 3. Architecture

```
Browser / Android App
        │  HTTPS + JWT
        ▼
FastAPI Backend
  ├─ Auth service    (phone → OTP → 2FA)
  ├─ File service    (upload, download, folders, trash)
  ├─ Chunk engine    (split / merge / streaming)
  ├─ Crypto service  (optional AES-256-GCM)
  ├─ Thumbnail svc
  └─ DB backup svc   (DB ki encrypted copy Telegram me)
        │                     │
        ▼                     ▼
 SQLite / Postgres     Telegram (MTProto)
 (metadata)            Private channel = storage
```

**Golden rule:** Files Telegram me hain, lekin "kaun si file kahan hai" metadata DB me hai. DB gaya to map gaya. Isliye DB ka auto-backup compulsory hai.

## 4. Folder Structure

```
televault/
├── backend/
│   ├── app/
│   │   ├── main.py
│   │   ├── config.py
│   │   ├── database.py
│   │   ├── models/        # user, file, folder, file_part, upload_job
│   │   ├── schemas/
│   │   ├── routers/       # auth, files, folders, share, backup
│   │   ├── services/
│   │   │   ├── telegram_client.py
│   │   │   ├── chunker.py
│   │   │   ├── crypto.py
│   │   │   ├── thumbnails.py
│   │   │   └── db_backup.py
│   │   └── workers/upload_worker.py
│   ├── requirements.txt
│   └── .env
├── frontend/
│   ├── app/
│   │   ├── login/
│   │   ├── drive/[[...folder]]/
│   │   ├── photos/
│   │   ├── trash/
│   │   └── settings/
│   ├── components/
│   └── lib/api.ts
├── docs/
└── docker-compose.yml
```

## 5. Database Schema

- **users**: id, telegram_user_id, session_encrypted, storage_channel_id, is_premium, created_at
- **folders**: id, user_id, parent_id, name, created_at, deleted_at
- **files**: id, user_id, folder_id, name, size, mime_type, sha256, is_encrypted, thumbnail_path, taken_at, created_at, deleted_at
- **file_parts**: id, file_id, part_index, tg_message_id, part_size, part_sha256
- **upload_jobs**: id, user_id, file_id, status (queued / uploading / done / failed), progress, error
- **share_links**: id, file_id, token, expires_at, password_hash
- **devices**: id, user_id, device_name, last_sync_at

## 6. Features (priority order)

### Phase 1 — MVP
1. Telegram login (phone + OTP + 2FA)
2. Private channel auto-create
3. File upload (`force_document=True`)
4. Folder create / rename / move / delete
5. Download + image/video preview (Range streaming)
6. Upload progress + pause / resume / retry

### Phase 2
7. Chunking: 2 GB se bade files todna. Chunk size **1.5 GB** (Premium ho to 3.5 GB). Download pe stream karke jodna.
8. Duplicate detection (SHA-256)
9. Search, sort, grid / list view
10. Trash (30 din restore)
11. Thumbnails (local cache)
12. **DB auto-backup**: roz encrypted copy channel me

### Phase 3
13. Optional client-side encryption (AES-256-GCM, har chunk ka alag nonce)
14. Share links (expiry + password)
15. Multi-user (har user ka apna Telegram login)
16. Storage dashboard

## 7. API Endpoints

```
POST   /auth/send-code        POST /auth/verify-code
POST   /auth/verify-2fa       GET  /auth/me
GET    /files?folder_id=      POST /files/upload
GET    /files/{id}/download   GET  /files/{id}/stream   (Range support)
DELETE /files/{id}            POST /files/{id}/restore
POST   /folders               PATCH /folders/{id}
GET    /search?q=             POST /share/{file_id}
GET    /uploads/status        POST /backup/db
POST   /sync/check            (mobile: "ye hashes already uploaded hain?")
```

## 8. Mobile App Plan (web ke baad)

- Kotlin + Jetpack Compose
- **MediaStore** se gallery scan, **ContentObserver** se naya photo/video detect
- **WorkManager** background upload; constraints: Wi-Fi only, charging only (optional)
- Local Room DB: har file ka hash + status
- Pehle `/sync/check`, phir sirf nayi files upload
- Foreground notification with progress
- Restore: naye phone pe login → list → select → download
- Pehle Android; iOS me background upload pe restrictions zyada hain

## 9. Security (skip mat karna)

1. Telethon **session string encrypt karke** DB me (Fernet/AES). Ye tumhare Telegram account ki chabi hai.
2. API ID / hash `.env` me, GitHub pe kabhi push nahi.
3. JWT + HTTPS compulsory.
4. Rate limiting + Telegram **FloodWait** handling (wait + retry).
5. **Alag dedicated Telegram account** storage ke liye, main account nahi.
6. Sensitive files ke liye encryption on.

## 10. Risks (honest)

- Telegram ne storage ka official promise nahi kiya. **3-2-1 rule**: important cheezein (family photos, documents) ki ek aur copy rakho (external HDD / Google 15 GB).
- Public app banoge to har user ka apna Telegram login hona chahiye.
- Play Store pe daalne se pehle Telegram API terms check karo.
- Bahut heavy / bulk automated upload pe limits ya ban ka risk hota hai. Normal personal use me kam hai.

---

## 11. UI / Design Direction (AI slop nahi chahiye)

### Palette (cool, paper-like, bina warm cream ke)

| Name | Hex | Use |
|---|---|---|
| Fog | `#EDF0F3` | Page background |
| Sheet | `#FAFBFC` | File list / panels |
| Ink | `#1B2433` | Text (pure black nahi) |
| Slate | `#5F6B7C` | Secondary text, meta |
| Rule | `#D5DBE2` | Borders, row dividers |
| Marigold | `#E3A008` | **Sirf** active upload / progress ke liye |
| Fault | `#C0392B` | Sirf errors |

Dark mode: Fog → `#161B24`, Sheet → `#1D2430`, Ink → `#E6EAF0`. Marigold same rahe.

### Typography
- Hanken Grotesk (ya Instrument Sans). Weights: 400, 500, 600.
- Tabular numerals (`font-variant-numeric: tabular-nums`).
- Sentence case everywhere.

### Layout
- Drive view = dense list, 40 px rows, hairline dividers.
- Radius: inputs/buttons 6px, panels 10px, thumbnails 2px.

---

## 12. Build Roadmap

| Step | Kaam | Test |
|---|---|---|
| 1 | Backend skeleton + Telegram login | OTP se login |
| 2 | Single file upload / download | 10 MB file |
| 3 | Folders + DB schema | Folder CRUD |
| 4 | Frontend: login, drive list, upload UI | End-to-end |
| 5 | Chunking | 3 GB file upload + download, hash match |
| 6 | Streaming preview + thumbnails + photos view | Video seek |
| 7 | Dedup + trash + search | Same file dobara upload |
| 8 | DB backup + encryption | DB delete karke restore |
| 9 | Mobile app (Android) | Naya photo → auto upload |

