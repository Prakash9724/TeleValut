# TeleVault Android Companion App

Native **Kotlin + Jetpack Compose** Android client for TeleVault with automatic background camera roll backup via **MediaStore**, **Room**, **WorkManager** (`TriggerContentUri` + Foreground Service), and **SHA-256 deduplication**.

## Features
- **Telegram Auth Flow**: Phone OTP + Telegram 2FA Password + TeleVault TOTP Authenticator (`EncryptedSharedPreferences` JWT storage).
- **Drive Browser**: Folder breadcrumbs, create/delete folders, upload any document via SAF picker, search (`GET /api/search`), starred favorites, Android ShareSheet links, and original-quality downloads to `Downloads/TeleVault`.
- **Photos Gallery**: High-density 3-column timeline (`GET /api/photos`) with authenticated Coil thumbnails (`sm` / `md`) and full-screen photo lightbox.
- **Auto-Backup & Sync**:
  - Scans `MediaStore.Images` and `MediaStore.Video`
  - Computes streaming SHA-256 hashes locally in Room
  - Calls `POST /api/sync/check` before uploading so already-backed-up media is never uploaded twice
  - Respects Wi-Fi Only and While Charging constraints
  - Re-arms `TriggerContentUri` work automatically whenever new camera photos/videos arrive

## Running on Emulator vs Physical Phone
1. **Start Backend on all interfaces** (so your phone on the same Wi-Fi can connect):
   ```powershell
   cd backend
   .\venv\Scripts\uvicorn.exe app.main:app --host 0.0.0.0 --port 8000 --reload
   ```
2. **Server URL in App Login**:
   - **Android Emulator**: use default `http://10.0.2.2:8000`
   - **Physical Android Phone (same Wi-Fi)**: use `http://<YOUR_PC_LAN_IP>:8000` (e.g. `http://192.168.1.15:8000`)
3. **Open in Android Studio**:
   - Open `d:\tgdrive\android` in Android Studio Ladybug / Koala+ (JDK 17, Android SDK 35).
   - Let Gradle Sync (`8.10.2`) download dependencies and click **Run**.
