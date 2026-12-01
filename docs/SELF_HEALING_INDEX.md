# Self-Healing Index (Feature T1-1) Architecture & Technical Specification

## 1. Overview & Core Philosophy
The **Self-Healing Index** guarantees that if the local database is lost, corrupted, or wiped, the user's entire library—including folder hierarchies, file names, multi-part chunk relationships, timestamps, and trash status—can be recovered completely from the Telegram storage channel alone.

The system is designed around a **Checkpoint + Log Replay** architecture:
1. **Periodic Checkpoints**: Compact, gzipped JSON snapshots (`televault-index-<n>.json.gz`) uploaded to Telegram containing the complete metadata graph up to a known `high_water_message_id`.
2. **Log Replay**: Between checkpoints, individual mutations are logged:
   - File uploads and part slices write **TV1** captions.
   - File edits (rename, move, trash, restore) edit the message caption.
   - Folder operations (create, rename, move, delete) post small text event messages: `TV1F {json}`.
   - Permanent file purges post small text delete messages: `TV1X {json}`.
3. **Rebuild Engine**: On total DB loss, the rebuilder loads the latest valid checkpoint, replays subsequent logs forward using an overlap window, verifies message existence on Telegram, and reconstructs the database with 100% parity.

---

## 2. Caption Metadata Specification (The Log)

Every message containing a file or file part receives a caption adhering to a strict **$\le 1000$ character budget** (Telegram hard limit is 1024 chars):

- **Line 1**: Human-readable file name (truncated to $\le 120$ characters) or `"Encrypted file"`.
- **Line 2**: `"TV1 "` followed by compact JSON with short keys, or `"TV1E "` followed by base64url-encoded ciphertext.

### JSON Key Dictionary
| Key | Type | Description |
|---|---|---|
| `v` | int | Schema version (always `1`) |
| `f` | UUID | Stable, permanent file ID |
| `g` | UUID | Upload group ID (shared across all parts of a chunked file) |
| `p` | int | Part index (1-based: 1, 2, ... $n$) |
| `n` | int | Total parts count |
| `h` | hex | SHA-256 hash of this specific part's stored bytes |
| `s` | int | Size in bytes of this part |
| `S` | int | Total file size in bytes |
| `d` | UUID / null | Folder ID where the file lives |
| `c` | int | Creation Unix timestamp (seconds) |
| `t` | int / null | Photo/Video taken timestamp (EXIF) if available |
| `m` | str | MIME type |
| `e` | int | Encryption flag: `0` (plain), `1` (encrypted), `2` (locked vault) |
| `dl` | int | Deleted timestamp (epoch seconds when in trash, `0` if active) |
| `nm` | str | Full original file name (omitted first if caption approaches limit) |

### Caption Privacy Modes
- **Readable (default)**: Line 1 has the filename, Line 2 is `TV1 ` + compact JSON.
- **Encrypted**:
  - Line 1 is `"Encrypted file"`.
  - Line 2 is `"TV1E "` + `base64url(salt[16] + nonce[12] + AES-256-GCM ciphertext)`.
  - The 256-bit encryption key is derived using **Argon2id** (`length=32`, `iterations=2`, `lanes=4`, `memory_cost=64MB`) from a user passphrase.
  - Plaintext passphrases are never stored on disk. Only salt and verification tokens are stored at rest.

---

## 3. Folder Event Log (`TV1F`) & Permanent Delete Log (`TV1X`)

Because folders and hard deletes do not possess dedicated Telegram file messages, mutations between checkpoints are logged as small text messages in the storage channel:

1. **Folder Events (`TV1F`)**:
   `TV1F {"v":1,"op":"create"|"rename"|"move"|"delete","id":"<folder_id>","name":"...","parent_id":"...","ts":<unix_ts>}`
   - Automatically posted whenever folders are created, renamed, moved, or deleted.
   - Replayed chronologically during rebuild to reconstruct folder trees even if no checkpoint has run yet.
2. **Permanent File Deletes (`TV1X`)**:
   `TV1X {"v":1,"op":"hard_delete","id":"<file_id>","ts":<unix_ts>}`
   - Posted when a file is permanently purged from trash or storage.
   - Prevents purged files from resurrecting during post-checkpoint log replay.
3. **Automatic Log Pruning**:
   - When a new checkpoint is successfully created, all older `TV1F` and `TV1X` messages covered by `msg.id <= checkpoint.high_water_message_id` are purged from the channel to prevent unbounded log accumulation.

---

## 4. Checkpoints & Auto-Trigger Rules

Checkpoints are stored as `televault-index-<n>.json.gz` documents in Telegram with caption:
`TeleVault checkpoint <seq> high_water_message_id=<id>`.

### Triggers
1. **Debounced Folder Mutation**: 30-second debounce after any folder creation, rename, or hierarchy move (`schedule_auto_checkpoint(delay_seconds=30)`).
2. **File Threshold**: Every 500 newly uploaded files.
3. **Periodic Sweep**: Daily maintenance cron job (`check_periodic_checkpoints()`).
4. **Stale Threshold**: If no checkpoint has succeeded within **24 hours**, `GET /api/vault/status` reports `checkpoint_stale=True` with a warning badge in the UI.

### Checkpoint Race Safety (Overlap Replay)
When concurrent uploads occur while a checkpoint is being compiled, the high-water mark could race with in-flight messages. The engine resolves this by:
- Setting `replay_start_msg_id = max(0, high_water_msg_id - 500)`.
- Replaying the last 500 messages forward from the checkpoint. Because log replay is strictly idempotent, overlapping messages update existing records without creating duplicates.

---

## 5. Rebuild Verification & Ghost Message Detection

After loading a checkpoint and replaying the log, the rebuilder executes batched Telegram verification (`client.get_messages(ids=batch_ids)`):
- If any Telegram message was deleted out-of-band directly in Telegram, the file is **NOT** resurrected into the healthy library.
- It is flagged with `is_missing=True` and `missing_reason="telegram_message_deleted"`, and reported under `missing_files` in the recovery drill report.
- Missing folder hierarchies (e.g. if a folder was deleted or never recorded) automatically place orphaned files into `"Recovered / <folder_id>"`.

---

## 6. Security & Secrets Protection

1. **Passphrase Handling**:
   - The CLI tool `rebuild_index.py` **NEVER** accepts `--passphrase` from `argv` (to prevent exposure in process lists like `ps -ef`).
   - Passphrases are read via:
     - Interactive terminal prompt: `getpass.getpass()`.
     - Environment variable: `--passphrase-env <VAR_NAME>`.
     - Secure file path: `--passphrase-file <PATH>`.
2. **SecretsLogFilter**:
   - Automatically sanitizes root, uvicorn, and application loggers.
   - Generic regex matching Telethon string sessions across all Data Centers (DC1 through DC5): `1[0-9A-Za-z_\-+/]{240,400}={0,2}`.
   - Redacts query parameters (`?code=...`, `&phone_code_hash=...`, `&token=...`, `&passphrase=...`).
   - Redacts request and form bodies for credentials.
   - Redacts exception tracebacks (`record.exc_info` and `record.exc_text`).

---

## 7. Job Runner & Throttling
All background maintenance tasks (caption synchronization, backfill, checkpoint generation) run through the persistent `jobs` table:
- **Priority Queue**: `1` (User Actions) > `2` (Thumbnails) > `3` (Maintenance).
- **Federated Throttling**: Maintenance jobs automatically yield (`is_user_active() == True`) whenever:
  - An HTTP file upload is in progress.
  - The thumbnail queue depth exceeds 5 items or active thumbnails are rendering.
  - External channel import scanning is active.
- **FloodWait Protection**: Captures `telethon.errors.FloodWaitError`, pauses the job, sets `next_run_at = now + retry_after`, and retries without dropping progress.
