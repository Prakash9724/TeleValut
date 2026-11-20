# TeleVault — Personal Cloud Storage

TeleVault is a self-hosted, private cloud storage solution backed by your personal Telegram channel. It provides an unlimited, secure personal vault with a paper-aesthetic engineering design.

---

## Architecture

- **Backend:** Python 3.13, FastAPI, Telethon (Telegram MTProto client), SQLite with Alembic migrations, Fernet session encryption.
- **Frontend:** React 19, Vite, JSX, Tailwind CSS, Lucide icons, Vitest, Playwright.
- **Storage Layer:** User's private Telegram storage channel (`force_document=True` to preserve bit-for-bit quality without compression).

---

## Key Features

1. **Authentication (Phase F1):**
   - Phone number formatting with international prefix selection.
   - 5-digit Telegram OTP code with resend countdown.
   - Cloud Password Two-Factor Authentication (2FA).
   - QR code authentication with live status polling.

2. **Drive & File Explorer (Phase F2):**
   - Root and nested directory explorer with live breadcrumbs navigation.
   - Inline folder creation and inline file renaming (`F2`).
   - Context menus, drag-and-drop file organization, and target move dialog.
   - Details panel with EXIF inspection and size breakdown.
   - Soft-delete with transient undo toast notifications.

3. **Resumable Upload Engine (Phase F3):**
   - Pre-flight SHA-256 streamed hashing in a dedicated Web Worker.
   - Duplicate collision detection ("Already in your storage" modal).
   - Resumable chunked uploading with multi-part Telegram segment tracking.
   - Collapsible upload tray and mobile `/uploads` queue.
   - Auto-retry with exponential backoff and `FLOOD_WAIT` live countdown.

4. **Media & Preview System (Phase F4):**
   - Dual authentication media pipeline: LRU object URL blob caching for thumbnails, and short-lived Range streaming tokens for video/audio.
   - Full-screen `PreviewOverlay` (`?preview=<fileId>`).
   - Image viewer with pan, zoom, rotate, and 100% fit toggle.
   - HTML5 video/audio player with position remembrance and speed controls.
   - Sandboxed PDF viewer and DOMPurify-sanitized markdown/text inspection.
   - Photos view (`/photos`) with justified masonry layout.

5. **Search & Organization (Phase F5):**
   - Global debounced search dropdown (`/`) and full search results page (`/search`).
   - Command Palette (`Ctrl/Cmd + K`).
   - Recent files (`/recent`) grouped chronologically.
   - Starred favorites (`/favorites`).
   - Trash bin (`/trash`) with 30-day retention countdown and typed permanent purge.
   - Public share links (`/shared` and `/s/:token`) with password protection and expiry dates.

6. **Settings & Polish (Phase F6):**
   - Profile settings with avatar initials, masked phone, and Telegram Premium badge.
   - Storage dashboard with ONE segmented horizontal bar (no donut/pie charts), top 20 largest files, hash duplicates with "Keep one, trash the rest", and old large items.
   - Security settings with auto-lock timer (5, 15, 30, 60 min), lock screen overlay, and dedicated account reminder.
   - Appearance settings for Theme (System/Light/Dark), Density (Comfortable/Compact), Default view (List/Grid), Date format, and Reduced Motion.
   - PWA support with `manifest.webmanifest` and app-shell service worker.
   - Global keyboard shortcuts dialog (`?`) and two-key sequence navigation (`G` then `D`/`P`/`R`/`F`/`S`/`T`/`E`).

---

## Quick Start

### 1. Backend Setup
```bash
cd backend
python -m venv venv
# Windows:
venv\Scripts\activate
# Linux/Mac:
source venv/bin/activate

pip install -r requirements.txt
cp .env.example .env
# Edit .env with your TELEGRAM_API_ID and TELEGRAM_API_HASH
python run.py
```
Backend runs on `http://localhost:8000`.

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```
Frontend runs on `http://localhost:3000` with automated proxy to the FastAPI backend.

### 3. Running Tests
```bash
# Frontend Unit Tests (Vitest)
cd frontend
npm test

# Production Build
npm run build
```

---

## Documentation

- [Frontend Architecture & Guide](docs/FRONTEND.md)
- [Backend Gaps & API Contracts](docs/BACKEND_GAPS.md)
- [Production Security Headers](docs/SECURITY_HEADERS.md)

