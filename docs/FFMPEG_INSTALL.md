# Installing `ffmpeg` for TeleVault Video Thumbnails

TeleVault uses `ffmpeg` and `ffprobe` to extract oriented video frames, duration, width, and height for videos that do not already include a Telegram thumbnail.

## Windows
```powershell
winget install Gyan.FFmpeg
```
Restart your terminal/backend process so `ffmpeg` and `ffprobe` are on `PATH`, or set `FFMPEG_PATH` in `backend/.env`:
```env
FFMPEG_PATH=C:\Users\<user>\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_...\bin\ffmpeg.exe
```

## Debian / Ubuntu Linux
```bash
sudo apt-get update && sudo apt-get install -y ffmpeg
```

## Verify
Start the backend and inspect `GET /health`:
```json
{
  "status": "ok",
  "capabilities": {
    "ffmpeg": true,
    "ffprobe": true,
    "pillow": true,
    "heif": true,
    "pdf": true
  }
}
```
