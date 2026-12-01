# TeleVault Fast Local Execution Guide

This document describes how to run TeleVault locally with maximum throughput, HTTP/2 multiplexing, non-blocking thumbnail pipelines, and in-memory metadata acceleration.

---

## 1. Prerequisites

- Python 3.10+ (virtual environment located at `backend/venv`)
- Node.js 18+ (`frontend/node_modules`)
- (Optional, Recommended) **Caddy Server** for automatic HTTP/2 multiplexing without SSL hassle:
  ```powershell
  winget install Caddy.Caddy
  # or download from https://caddyserver.com
  ```

---

## 2. Start Services

### Option A: Fast Production-like HTTP/2 Stack (Recommended)

1. **Terminal 1: Start Backend (FastAPI + ORJSON + SQLite WAL)**
   ```powershell
   cd backend
   .\venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```

2. **Terminal 2: Start Frontend (Vite)**
   ```powershell
   cd frontend
   npm run dev
   ```

3. **Terminal 3: Start Caddy Reverse Proxy (HTTP/2 on port 8443)**
   ```powershell
   caddy run
   ```
   Open `https://localhost:8443` in your browser.
   - All `/api/*` calls route to `127.0.0.1:8000` with HTTP/2 stream multiplexing (no 6-connection per host limit).
   - All frontend HTML/JS/CSS assets route to `127.0.0.1:3000`.

---

### Option B: Direct Dev Stack

1. **Terminal 1: Backend**
   ```powershell
   cd backend
   .\venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
   ```

2. **Terminal 2: Frontend**
   ```powershell
   cd frontend
   npm run dev
   ```
   Open `http://localhost:3000`. Vite automatically proxies `/api` to `http://127.0.0.1:8000`.

---

## 3. Performance Architecture Highlights

1. **HTTP/2 Multiplexing**: Eliminates browser head-of-line blocking for 50+ concurrent image requests.
2. **Fast-Path Telegram Previews**: Photos download ~320px `PhotoSize` (~20-50KB) instead of original files (10-50MB); documents/videos download native Telegram thumbnails.
3. **LQIP Inline First Paint**: List endpoints (`/photos`, `/folders/{id}`, `/files`) return inline `tiny_data_uri` (24-32px base64 WebP ~400B) for instant < 50ms rendering with zero layout shift.
4. **Immediate Non-Blocking Contract**: `GET /files/{id}/thumbnail` returns in < 100ms. If not yet derived, returns `202 Accepted` with `Retry-After: 2` header while enqueueing with Priority 1.
5. **Zero DB Session Leaks**: 3-phase DB lifecycle (Phase A read -> Phase B slow I/O with 0 open sessions -> Phase C write).
6. **In-Memory Metadata Cache**: 3-second read-through TTL cache on `/photos`, `/folders`, and `/files`, invalidated immediately on writes.
