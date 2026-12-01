"""
Caption metadata service for TeleVault Tier 1 self-healing index.

Encodes and decodes per-file / per-part metadata in Telegram message captions:
  Line 1: Human-readable file name (truncated to <= 120 chars) or "Encrypted file"
  Line 2: "TV1 " + compact JSON, or "TV1E " + base64url(salt + nonce + AES-256-GCM ciphertext)

Budget: Entire caption strictly <= 1000 characters.
"""

import base64
import json
import logging
import os
from typing import Any, Dict, Optional, Tuple
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.argon2 import Argon2id

logger = logging.getLogger("televault.caption_metadata")

MAX_CAPTION_BUDGET = 1000
MAX_LINE1_LENGTH = 120
SCHEMA_VERSION = 1

# In-memory key cache: (passphrase, salt_bytes) -> 32-byte derived key
_KEY_CACHE: Dict[Tuple[str, bytes], bytes] = {}


def derive_vault_key(passphrase: str, salt: bytes) -> bytes:
    """
    Derives a 256-bit AES key from user passphrase using Argon2id.
    Caches derived keys to speed up bulk replay operations.
    """
    cache_key = (passphrase, salt)
    if cache_key in _KEY_CACHE:
        return _KEY_CACHE[cache_key]

    # Standard Argon2id configuration
    kdf = Argon2id(
        salt=salt,
        length=32,
        iterations=2,
        lanes=4,
        memory_cost=64 * 1024,  # 64 MB
    )
    key = kdf.derive(passphrase.encode("utf-8"))
    if len(_KEY_CACHE) > 32:
        _KEY_CACHE.clear()
    _KEY_CACHE[cache_key] = key
    return key


def format_caption(
    file_id: str,
    upload_group_id: str,
    part_index: int,
    total_parts: int,
    part_sha256: str,
    part_size: int,
    total_size: int,
    folder_id: Optional[str] = None,
    created_at_ts: Optional[int] = None,
    taken_at_ts: Optional[int] = None,
    mime_type: Optional[str] = None,
    encryption_flag: int = 0,
    deleted_at_ts: Optional[int] = None,
    file_name: Optional[str] = None,
    privacy: str = "readable",
    passphrase: Optional[str] = None,
    salt: Optional[bytes] = None,
    is_locked: bool = False,
    encrypted_meta: Optional[str] = None,
) -> str:
    """
    Generates a TV1 or TV1E caption adhering to the strict <= 1000 char budget.
    """
    if is_locked:
        raw_name = f"locked-{str(file_id)[:8]}.bin"
        mime_type = "application/octet-stream"
    else:
        raw_name = (file_name or "file").strip()

    # Normalize folder_id if empty or None
    fid = str(folder_id) if folder_id else None

    # Base payload dict with short keys
    payload: Dict[str, Any] = {
        "v": SCHEMA_VERSION,
        "f": str(file_id),
        "g": str(upload_group_id),
        "p": int(part_index),
        "n": int(total_parts),
        "h": str(part_sha256),
        "s": int(part_size),
        "S": int(total_size),
        "d": fid,
        "c": int(created_at_ts) if created_at_ts else 0,
        "t": int(taken_at_ts) if taken_at_ts else None,
        "m": mime_type or "application/octet-stream",
        "e": 1 if is_locked else int(encryption_flag),
        "dl": int(deleted_at_ts) if deleted_at_ts else 0,
        "nm": raw_name,
    }

    if is_locked:
        payload["lk"] = 1
        if encrypted_meta and len(encrypted_meta) <= 500:
            payload["em"] = encrypted_meta

    if privacy == "encrypted":
        if not passphrase:
            raise ValueError("Passphrase is required for encrypted caption privacy")

        line1 = "Encrypted file"
        if salt is None:
            salt = os.urandom(16)
        key = derive_vault_key(passphrase, salt)
        aesgcm = AESGCM(key)
        nonce = os.urandom(12)

        # First try full payload with filename
        json_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        ct = aesgcm.encrypt(nonce, json_bytes, None)
        b64_enc = base64.urlsafe_b64encode(salt + nonce + ct).decode("ascii")
        caption = f"{line1}\nTV1E {b64_enc}"

        if len(caption) > MAX_CAPTION_BUDGET:
            # Drop nm to fit within budget
            payload.pop("nm", None)
            json_bytes = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            ct = aesgcm.encrypt(nonce, json_bytes, None)
            b64_enc = base64.urlsafe_b64encode(salt + nonce + ct).decode("ascii")
            caption = f"{line1}\nTV1E {b64_enc}"

        return caption

    # Readable privacy
    line1 = raw_name[:MAX_LINE1_LENGTH]
    compact_json = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    caption = f"{line1}\nTV1 {compact_json}"

    if len(caption) > MAX_CAPTION_BUDGET:
        # Step 1: drop nm
        payload.pop("nm", None)
        compact_json = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        caption = f"{line1}\nTV1 {compact_json}"

        # Step 2: if still over budget, shorten line1
        if len(caption) > MAX_CAPTION_BUDGET:
            excess = len(caption) - MAX_CAPTION_BUDGET
            new_line1_len = max(10, len(line1) - excess - 3)
            line1 = line1[:new_line1_len] + "..."
            caption = f"{line1}\nTV1 {compact_json}"

    return caption


def parse_caption(caption_text: Optional[str], passphrase: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Parses a TV1 or TV1E caption into a normalized dictionary.
    Returns None if the caption does not match TV1 or TV1E.
    """
    if not caption_text or not isinstance(caption_text, str):
        return None

    lines = caption_text.strip().split("\n", 1)
    line1 = lines[0].strip() if lines else ""
    line2 = lines[1].strip() if len(lines) > 1 else ""

    raw_json_str = None
    is_encrypted = False

    if line2.startswith("TV1 "):
        raw_json_str = line2[4:].strip()
    elif line2.startswith("TV1E "):
        is_encrypted = True
        if not passphrase:
            raise ValueError("Passphrase required to decrypt TV1E caption")
        b64_enc = line2[5:].strip()
        try:
            raw_bytes = base64.urlsafe_b64decode(b64_enc)
            salt = raw_bytes[:16]
            nonce = raw_bytes[16:28]
            ciphertext = raw_bytes[28:]
            key = derive_vault_key(passphrase, salt)
            aesgcm = AESGCM(key)
            decrypted = aesgcm.decrypt(nonce, ciphertext, None)
            raw_json_str = decrypted.decode("utf-8")
        except Exception as exc:
            raise ValueError(f"Failed to decrypt TV1E caption: {exc}") from exc
    elif line1.startswith("TV1 "):
        # Single-line fallback
        raw_json_str = line1[4:].strip()
    elif line1.startswith("TV1E "):
        is_encrypted = True
        if not passphrase:
            raise ValueError("Passphrase required to decrypt TV1E caption")
        b64_enc = line1[5:].strip()
        try:
            raw_bytes = base64.urlsafe_b64decode(b64_enc)
            salt = raw_bytes[:16]
            nonce = raw_bytes[16:28]
            ciphertext = raw_bytes[28:]
            key = derive_vault_key(passphrase, salt)
            aesgcm = AESGCM(key)
            decrypted = aesgcm.decrypt(nonce, ciphertext, None)
            raw_json_str = decrypted.decode("utf-8")
        except Exception as exc:
            raise ValueError(f"Failed to decrypt TV1E caption: {exc}") from exc
    else:
        return None

    try:
        data = json.loads(raw_json_str)
    except Exception as exc:
        logger.warning(f"Failed to parse TV1 JSON: {exc}")
        return None

    if not isinstance(data, dict) or data.get("v") != SCHEMA_VERSION:
        return None

    # Derive human readable name
    file_name = data.get("nm")
    if not file_name:
        if not is_encrypted and line1 and not line1.startswith("TV1"):
            file_name = line1
        else:
            file_name = f"recovered_{data.get('f', 'file')}"

    return {
        "schema_version": data.get("v", 1),
        "file_id": str(data.get("f")),
        "upload_group_id": str(data.get("g")),
        "part_index": int(data.get("p", 1)),
        "total_parts": int(data.get("n", 1)),
        "part_sha256": str(data.get("h")),
        "part_size": int(data.get("s", 0)),
        "total_size": int(data.get("S", data.get("s", 0))),
        "folder_id": str(data.get("d")) if data.get("d") else None,
        "created_at_ts": data.get("c"),
        "taken_at_ts": data.get("t"),
        "mime_type": data.get("m", "application/octet-stream"),
        "encryption_flag": int(data.get("e", 0)),
        "deleted_at_ts": int(data.get("dl", 0)),
        "file_name": file_name,
        "is_encrypted": is_encrypted,
        "is_locked": bool(data.get("lk", 0)),
        "encrypted_meta": data.get("em"),
    }
