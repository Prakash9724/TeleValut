# Feature T1-1: Self-Healing Index Specification & Guide

## 1. Overview
The **Self-Healing Index** guarantees that if the SQLite database is ever lost, wiped, or corrupted, the entire TeleVault library (files, parts, folders, names, timestamps, trash status, favourites) can be completely reconstructed from the Telegram storage channel alone.

Architecture: **Checkpoint + Log Replay**.

---

## 2. Caption Metadata Schema (The Log)
Every message uploaded to Telegram holds a caption:
- **Line 1**: Human-readable file name (truncated to $\le 120$ characters) or `"Encrypted file"`.
- **Line 2**:
  - Readable: `"TV1 "` followed by compact JSON with short keys.
  - Encrypted: `"TV1E "` followed by `base64url(salt[16] + nonce[12] + AES-256-GCM ciphertext)`.

### Key Dictionary
| Key | Type | Description |
|---|---|---|
| `v` | int | Schema version (1) |
| `f` | UUID | Stable file ID |
| `g` | UUID | Upload group ID (shared across multi-part chunks) |
| `p` | int | Part index (1-based) |
| `n` | int | Total parts count |
| `h` | hex | SHA-256 hash of this part's stored bytes |
| `s` | int | Size in bytes of this part |
| `S` | int | Total file size in bytes |
| `d` | UUID/null | Folder ID the file lives in |
| `c` | int | Created timestamp (Unix epoch seconds) |
| `t` | int/null | Taken timestamp (EXIF) |
| `m` | str | MIME type |
| `e` | int | Encryption flag (0=plain, 1=user, 2=locked) |
| `dl` | int | Deleted timestamp (epoch seconds when in trash, 0 if active) |
| `nm` | str | Full file name (dropped if caption exceeds 1000 chars) |

### Budget
- Normal Telegram accounts allow up to 1024 characters per caption.
- `caption_metadata.py` enforces a strict **1000 character maximum budget**. If exceeded, `"nm"` is dropped first, followed by line 1 name truncation.

---

## 3. Checkpoints
- **Pinned Root Marker**: `TeleVault vault <vault_id> schema 1` pinned at the top of the channel.
- **Checkpoint Document**: `televault-index-<n>.json.gz` uploaded to the channel with caption:
  `TeleVault checkpoint <seq> high_water_message_id=<id>`.
  Contains:
  - All folders (id, name, parent_id, timestamps, deleted_at)
  - All files (id, name, mime, size, sha256, folder_id, timestamps, is_favourite)
  - All parts (file_id, part_index, telegram_message_id, part_size, part_sha256)
  - Settings (caption_privacy)
  - `high_water_message_id`: newest Telegram message included in checkpoint
- **Retention**: Keeps last 5 checkpoints; automatically purges older checkpoint messages.
- **Trigger**: Automatic every 500 uploads / 24 hours, or manual via Settings > Backup.

---

## 4. Rebuild Tool & Replay Algorithm
### CLI Tool
```bash
python -m app.tools.rebuild_index --channel <id> [--dry-run] [--into <new db>] [--passphrase ...]
```
### Rebuild Algorithm
1. Locates the pinned marker `TeleVault vault <vault_id> schema 1` to verify channel ownership.
2. Scans backward to load the latest valid `televault-index-*.json.gz` checkpoint into memory.
3. If checkpoint is corrupt, falls back to the previous checkpoint or full head-to-tail channel scan.
4. Replays all captions chronologically for:
   - All messages where `msg.id > high_water_message_id` (new uploads).
   - All messages where `msg.edit_date >= checkpoint_created_at` (subsequent renames, moves, trashes, restores).
5. Assembles multi-part files matching group ID `g` and part indices $0 \dots n-1$. Missing slices are flagged as `is_incomplete`.
6. Missing folder IDs are restored as placeholder folders: `"Recovered folder <short-id>"`.

---

## 5. Background Workers & Debounced Queue
- **Caption Sync Queue**: Renaming, moving, or trashing files enqueues a debounced job `caption_sync_{file_id}` in `job_runner`. Telethon `edit_message` runs in background with `FloodWaitError` backoff.
- **Backfill Job**: `POST /api/vault/backfill` iterates existing Telegram messages and applies `TV1` captions throttled to $\le 20$ edits/min.

---

## 6. Verification
- Foundations test: [backend/tests/test_foundations.py](file:///d:/tgdrive/backend/tests/test_foundations.py) (All passed).
- Acceptance test suite: [backend/tests/test_t1_self_healing_index.py](file:///d:/tgdrive/backend/tests/test_t1_self_healing_index.py) (2,000 files, 44 folders, 3 multi-part files, 50 renames, 30 moves, 20 trashes, full DB drop and rebuild, encrypted verification, corrupt checkpoint fallback — All passed).
- Frontend production build: `npm run build` completed cleanly.
