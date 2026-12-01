# TeleVault Operations Runbook

This runbook covers disaster recovery procedures, self-healing index rebuilds, recovery drills, and routine index maintenance for TeleVault.

---

## 1. Disaster Recovery: Complete Database Rebuild

If the TeleVault SQLite database (`televault.db`) is lost, wiped, or unrecoverable, follow this procedure to restore the entire library from your Telegram storage channel.

### Prerequisites
- Access to the host running TeleVault.
- Python 3.11+ environment with dependencies installed (`backend/venv`).
- Your Telegram account phone number or User ID.
- If **Caption Privacy: Encrypted** was enabled: your vault passphrase.

### Procedure
1. **Stop the TeleVault Server**:
   ```bash
   # On Windows
   Get-Process uvicorn | Stop-Process
   # On Linux/macOS
   pkill -f uvicorn
   ```

2. **Run a Dry-Run Scan First**:
   To inspect what will be recovered without modifying any database:
   ```bash
   cd backend
   python -m app.tools.rebuild_index --channel <YOUR_STORAGE_CHANNEL_ID> --dry-run
   ```
   *If your captions are encrypted, provide the passphrase via environment variable or interactive prompt:*
   ```bash
   $env:TELEVAULT_PASSPHRASE="your_vault_passphrase"
   python -m app.tools.rebuild_index --channel <YOUR_STORAGE_CHANNEL_ID> --passphrase-env TELEVAULT_PASSPHRASE --dry-run
   ```

3. **Verify the Scan Summary**:
   Confirm:
   - Latest checkpoint was found and loaded.
   - Total files and folders match your expected library size.
   - Any missing messages (files deleted manually in Telegram) are identified.

4. **Execute Full Rebuild into a Clean Database**:
   ```bash
   # Rebuild into a target database
   python -m app.tools.rebuild_index --channel <YOUR_STORAGE_CHANNEL_ID> --into televault_restored.db --passphrase-env TELEVAULT_PASSPHRASE
   ```

5. **Swap in the Restored Database & Restart**:
   ```bash
   mv televault.db televault.db.bak
   mv televault_restored.db televault.db
   uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

---

## 2. Recovery Drill: Automated Parity Check

To verify database integrity and test index reconstruction periodically without touching production data:

### Via Web UI
1. Navigate to **Settings** > **Backup & Index Protection**.
2. Click **Run Recovery Drill**.
3. TeleVault spins up an isolated temporary SQLite in-memory database, downloads the latest checkpoint, replays forward logs, and generates a parity report comparing:
   - Folder count and hierarchy match.
   - Healthy file counts.
   - Missing/deleted Telegram messages.
4. Review the modal report. Parity should read **100% matched**.

### Via CLI Tool
```bash
cd backend
python -m app.tools.rebuild_index --channel <STORAGE_CHANNEL_ID> --dry-run
```

---

## 3. Caption Backfill Procedure

For files uploaded to TeleVault prior to Feature T1-1, message captions must be backfilled with `TV1` metadata to enable self-healing index recovery.

### Backfill Scoping Rules
- Backfill applies **strictly to files uploaded through TeleVault**.
- External imported channel sources are **skipped** by default to prevent modifying third-party messages.

### Running Backfill
1. Navigate to **Settings** > **Backup & Index Protection**.
2. Inspect the **Backfill Preview**:
   - Native TeleVault files to update.
   - Estimated time at safe rate (20 edits/min to prevent FloodWait).
3. Click **Start Backfill**.
4. The background job can be paused or resumed anytime via the **Pause** / **Resume** controls.

---

## 4. Troubleshooting Common Issues

### Issue A: "Passphrase required to decrypt TV1E caption"
- **Cause**: The vault uses Encrypted Caption Privacy, but no passphrase was provided.
- **Fix**: Provide the passphrase via `--passphrase-file <path>` or set the environment variable `--passphrase-env TELEVAULT_PASSPHRASE`. Never pass the passphrase as a command line argument.

### Issue B: "FloodWaitError: A wait of X seconds is required"
- **Cause**: Telegram API rate limits reached during rapid caption updates or message fetches.
- **Handling**: The TeleVault `JobRunner` automatically detects FloodWait, reads the required `retry_after` seconds, pauses the worker, and schedules resumption. Do not restart the server repeatedly, as Telegram extends FloodWait penalty on rapid reconnections.

### Issue C: "Checkpoint Stale" Warning in UI
- **Cause**: No checkpoint has been generated in $> 24$ hours.
- **Fix**: Click **Create Checkpoint Now** on the Index Protection card in Settings, or run `POST /api/vault/checkpoint`.

### Issue D: Files in "Recovered / <folder_id>"
- **Cause**: The parent folder was deleted or never had a recorded create event.
- **Handling**: TeleVault places orphan items in a synthetic `"Recovered / <id>"` folder so data is never lost. You can move these files back into your desired folder structure using the web interface.
