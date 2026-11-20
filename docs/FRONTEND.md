# TeleVault Frontend Documentation (React + Vite, JSX)

## 1. Overview & Architecture

TeleVault's frontend is a high-performance Single Page Application (SPA) designed to interface with a private Telegram channel backend. Built strictly with **React 19**, **Vite**, and standard **JSX**, it delivers an uncompromising paper-aesthetic utility interface inspired by classic engineering instruments.

### Core Principles
- **Paper Design Language:** Pure, legible typography and restrained palette without gradients, glassmorphism, glow effects, or decorative hero blocks.
- **Security-First Media Flow:** Media authentication handled via dual strategies—LRU object URL blob caching for authenticated thumbnails, and direct token-query streaming for Range-seekable video and audio.
- **Resilient Upload Pipeline:** Multi-part resumable chunking against Telegram file size limits (up to 4 GB for Premium), with live segmented progress and Web Worker SHA-256 pre-flight hashing.
- **Offline & PWA Ready:** Installable standalone PWA with app-shell service worker caching and offline banners.

---

## 2. TeleVault Design Tokens

The styling is governed by TeleVault's paper design system in `tailwind.config.js` and `src/lib/design-tokens.js`:

| Token | Hex Value | Role | Usage Rule |
|-------|-----------|------|------------|
| **Fog** | `#EDF0F3` | Primary page canvas | Global background for lists, modals, and app shell |
| **Sheet** | `#FAFBFC` | Card / surface | Toolbars, modals, panels, dropdowns |
| **Ink** | `#1B2433` | Primary text & dark accents | Headings, active icons, primary solid buttons |
| **Slate** | `#5F6B7C` | Muted secondary text | Subtitles, timestamps, breadcrumbs, passive icons |
| **Rule** | `#D5DBE2` | Border / hairline delimiter | 1px clean dividers, table borders, panel outlines |
| **Marigold** | `#E3A008` | Active progress only | **STRICT:** Used *only* for active progress bars, spinners, and upload indicators |
| **Fault** | `#C0392B` | Error / destructive state | **STRICT:** Used *only* for errors, destructive deletions, and offline alerts |

---

## 3. Directory Structure

```
frontend/
├── public/
│   ├── favicon.svg            # TeleVault paper padlock logo
│   ├── manifest.webmanifest   # PWA manifest
│   ├── sw.js                  # PWA app-shell service worker
│   └── workers/
│       └── sha256-worker.js   # Streamed Web Worker for pre-flight hash check
├── src/
│   ├── assets/
│   ├── components/            # Reusable UI components
│   │   ├── app-shell.jsx      # Top bar, sidebar, shortcuts & lock screen mount
│   │   ├── command-palette.jsx# Ctrl+K global action dialog
│   │   ├── confirm-dialog.jsx # Accessible confirmation modal with typed confirm
│   │   ├── context-menu.jsx   # Right-click context actions
│   │   ├── details-panel.jsx  # Slide-out file inspector
│   │   ├── duplicate-dialog.jsx# Upload collision modal
│   │   ├── error-boundary.jsx # Global error barrier
│   │   ├── folder-tree.jsx    # Hierarchy navigation tree
│   │   ├── keyboard-shortcuts-dialog.jsx # '?' shortcuts modal
│   │   ├── lock-screen.jsx    # Auto-lock idle overlay
│   │   ├── move-dialog.jsx    # Target folder selection modal
│   │   ├── offline-banner.jsx # Network & FLOOD_WAIT countdown banner
│   │   ├── search-dropdown.jsx# Debounced quick-search dropdown
│   │   ├── share-dialog.jsx   # Link creation modal
│   │   ├── tooltip.jsx        # Accessible tooltip wrapper
│   │   ├── undo-toast.jsx     # Transient undo notifications
│   │   └── upload-tray.jsx    # Collapsible upload progress manager
│   ├── features/
│   │   ├── media/             # Thumbnail LRU cache, Range streaming, icons
│   │   ├── photos/            # Justified-row masonry photo layout
│   │   └── preview/           # Full-screen PreviewOverlay (?preview=<fileId>)
│   ├── lib/
│   │   ├── api.js             # Fetch wrapper, JWT bearer injection, error model
│   │   ├── auth-context.jsx   # Authentication context & Telegram session state
│   │   ├── design-tokens.js   # TeleVault CSS tokens & palette
│   │   ├── features.js        # Feature flags, storage calculations, local stores
│   │   ├── formatters.js      # formatBytes, maskPhoneNumber, formatDateWithPref
│   │   ├── messages.js        # UI strings dictionary (i18n-ready)
│   │   ├── preferences.js     # User preferences store & auto-lock manager
│   │   ├── search-utils.js    # Highlight splitter & query parsers
│   │   └── upload-manager.js  # Resumable upload chunker & Web Worker bridge
│   ├── pages/
│   │   ├── Drive.jsx          # My Files (/drive, /drive/:folderId)
│   │   ├── Favorites.jsx      # Starred items (/favorites)
│   │   ├── Login.jsx          # Telegram Phone, 2FA, QR Login (/login)
│   │   ├── NotFound.jsx       # 404 Not Found (/404)
│   │   ├── Photos.jsx         # Photos gallery with justified layout (/photos)
│   │   ├── PublicShare.jsx    # Unauthenticated share link (/s/:token)
│   │   ├── Recent.jsx         # Chronologically grouped files (/recent)
│   │   ├── Search.jsx         # Full search page (/search)
│   │   ├── Settings.jsx       # 7-tab settings & storage inspection (/settings)
│   │   ├── Shared.jsx         # Active share links manager (/shared)
│   │   └── Uploads.jsx        # Mobile full-screen uploads queue (/uploads)
│   ├── App.jsx                # Route-level code splitting & navigation
│   ├── index.css              # Tailwind base, utilities, font configuration
│   └── main.jsx               # App entry, auto-lock init, service worker registration
```

---

## 4. Routing Table

| Route | Component | Access | Description |
|-------|-----------|--------|-------------|
| `/login` | `Login.jsx` | Public | Telegram phone code, password 2FA, QR code polling |
| `/drive` | `Drive.jsx` | Authenticated | Root file & folder explorer |
| `/drive/:folderId` | `Drive.jsx` | Authenticated | Specific folder directory view |
| `/photos` | `Photos.jsx` | Authenticated | Justified image & video timeline |
| `/recent` | `Recent.jsx` | Authenticated | Chronologically bucketed files |
| `/favorites`| `Favorites.jsx`| Authenticated | Starred files and folders |
| `/search` | `Search.jsx` | Authenticated | Full results with URL filter state |
| `/trash` | `Trash.jsx` | Authenticated | Soft-deleted items, 30-day retention |
| `/shared` | `Shared.jsx` | Authenticated | Active share link dashboard & revoke |
| `/settings` | `Settings.jsx`| Authenticated | Profile, Storage, Security, Backup, Appearance, Devices, Danger Zone |
| `/uploads` | `Uploads.jsx` | Authenticated | Mobile-optimized upload queue |
| `/s/:token` | `PublicShare.jsx`| Public | External link preview with password verification |
| `/404` | `NotFound.jsx`| Public | 404 item or page missing screen |

---

## 5. Keyboard Navigation & Shortcuts

- **Command Palette:** `Ctrl + K` or `Cmd + K`
- **Shortcuts Modal:** `?` (Shift + `/`)
- **Quick Search Focus:** `/`
- **Two-Key Navigation Sequences:**
  - `G` then `D` → Go to My Files (`/drive`)
  - `G` then `P` → Go to Photos (`/photos`)
  - `G` then `R` → Go to Recent (`/recent`)
  - `G` then `F` → Go to Favorites (`/favorites`)
  - `G` then `S` → Go to Shared (`/shared`)
  - `G` then `T` → Go to Trash (`/trash`)
  - `G` then `E` → Go to Settings (`/settings`)
- **Item Actions:**
  - `Space` → Open full-screen `PreviewOverlay`
  - `F2` → Inline item rename
  - `Delete` / `Backspace` → Move selected items to Trash
  - `V` → Toggle List / Grid view
  - `I` → Toggle Details inspector

---

## 6. Build & Test Commands

Run the following commands inside `frontend/`:

```bash
# Install dependencies
npm install

# Start Vite development server
npm run dev

# Run Vitest unit test suite
npm test

# Build production bundle with code-splitting
npm run build

# Run linter
npm run lint
```

