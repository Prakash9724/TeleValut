# TeleVault Disaster Recovery & 3-2-1 Mirror Runbook

## 1. Overview & Architecture

TeleVault Tier 1 Feature T1-3 implements independent redundant copies ("mirrors") to achieve strict **3-2-1 backup compliance**:
- **3 Copies**: Primary copy in Telegram + at least 1 external mirror outside Telegram.
- **2 Storage Media**: Telegram cloud storage + external NAS/hard drive or S3-compatible cloud bucket (AWS, Backblaze B2, Cloudflare R2, Wasabi, MinIO).
- **1 Off-Site / Independent Account**: Second Telegram account or third-party cloud destination.

---

## 2. Storage Layout on Mirror Targets

Every mirror target is fully self-contained. Even if the SQLite database is destroyed and the primary Telegram account is terminated, the target alone contains all raw data and metadata needed for 100% recovery:

```
<mirror_root>/
├── files/
│   ├── e3/
│   │   └── e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
│   └── 4f/
│       └── 4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945
├── manifests/
│   ├── 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d.json
│   └── f8e7d6c5-b4a3-2109-8765-43210fedcba9.json
└── index/
    ├── checkpoint_00001.json.gz
    └── checkpoint_00002.json.gz
```

### Manifest Format (`manifests/<file_id>.json`)
```json
{
  "schema": 1,
  "file_id": "0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d",
  "name": "annual_financial_report_2026.pdf",
  "folder_id": "f1e2d3c4-b5a6-7890-1234-56789abcdef0",
  "size": 15482910,
  "mime_type": "application/pdf",
  "is_encrypted": false,
  "created_at": "2026-11-24T10:00:00Z",
  "parts": [
    {
      "part_id": "part-uuid-1",
      "part_index": 1,
      "total_parts": 1,
      "part_sha256": "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
      "size": 15482910,
      "object_key": "files/4f/4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945"
    }
  ]
}
```

---

## 3. Disaster Scenarios & Recovery Procedures

### Scenario A: Corrupt or Missing File in Telegram (T1-2 Repair)
When an integrity check detects a deleted Telegram message, size mismatch, or checksum failure:
1. Navigate to **Settings > Backup > File Health** (or view the item in Drive).
2. Click **Repair from Mirror** or execute:
   ```bash
   POST /api/integrity/repair/{file_id}
   ```
3. **Execution Pipeline**:
   - Locates the healthy part on the primary mirror.
   - Streams bytes directly to a temporary buffer (decrypted if client-side encryption is enabled).
   - Re-uploads to the user's Telegram storage channel with a standard `TV1` caption.
   - Updates `file_parts.telegram_message_id` and marks the file resolved.

### Scenario B: Complete SQLite Database Loss or Corruption
If `televault.db` is destroyed:
1. Initialize a fresh database with migrations:
   ```bash
   python -m alembic upgrade head
   ```
2. Trigger Disaster Recovery Restore from any configured mirror target:
   ```bash
   POST /api/mirrors/{target_id}/restore
   ```
3. **Execution Pipeline**:
   - Scans `manifests/` across the target.
   - Reconstructs all Folders, Files, and FileParts in the new database.
   - All references to part hashes, sizes, and Telegram message IDs are restored.

### Scenario C: Primary Telegram Account Ban or Loss
If the primary Telegram account is permanently lost:
1. Connect a new Telegram account via **Settings > Profile**.
2. Mount or configure your external mirror target (Local folder or S3 bucket).
3. Call `restore` to populate the metadata.
4. TeleVault can then background re-upload content-addressed slices into the new account's channel with fresh `TV1` captions.

---

## 4. Client-Side Encryption Specification

For non-Telegram targets (Local external drive and S3):
- **Key Derivation**: `scrypt(passphrase, salt, n=16384, r=8, p=1, dklen=32)`
- **Stream Framing**:
  - Magic Header (4 bytes): `TVM1`
  - Salt (16 bytes)
  - Base Nonce (12 bytes)
  - Chunk Length (4 bytes, uint32 BE)
  - AES-GCM Tag (16 bytes)
  - Ciphertext (up to 256 KB)
- The remote storage provider (AWS, Cloudflare, Backblaze) has zero access to plain file bytes.

---

## 5. Security & Secret Redaction Guarantee

- All S3 secret keys (`secret_access_key`) and secondary Telegram session strings are encrypted at rest with Fernet (`crypto.py`).
- API responses mask secret keys with `********`.
- `secrets_filter.py` automatically scrubs AWS tokens and session strings from console and file logs.
