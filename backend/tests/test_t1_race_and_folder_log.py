"""
Hardening tests for Checkpoint Race, Folder Event Log (TV1F),
Permanent File Deletion (TV1X), and Rebuild Verification (Point 4, 5, 7).
"""

import asyncio
import datetime
import gzip
import io
import json
import os
import sys
import uuid
import pytest
from unittest.mock import AsyncMock, MagicMock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, Base, engine
from app.models.user import User
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.file_part import FilePart as FilePartModel
from app.services.caption_metadata import format_caption
from app.services.rebuild_engine import RebuildEngine


class MockTelegramChannel:
    """In-memory mock representing a Telegram storage channel message stream."""

    def __init__(self):
        self.messages = []
        self._next_id = 1

    def post_text(self, text: str, date=None) -> MagicMock:
        msg = MagicMock()
        msg.id = self._next_id
        self._next_id += 1
        msg.text = text
        msg.message = text
        msg.file = None
        msg.date = date or datetime.datetime.now(datetime.timezone.utc)
        msg.edit_date = None
        msg.empty = False
        self.messages.append(msg)
        return msg

    def post_document(self, caption: str, file_name: str, file_bytes: bytes, date=None) -> MagicMock:
        msg = MagicMock()
        msg.id = self._next_id
        self._next_id += 1
        msg.text = caption
        msg.message = caption
        msg.date = date or datetime.datetime.now(datetime.timezone.utc)
        msg.edit_date = None
        msg.file = MagicMock()
        msg.file.name = file_name
        msg._bytes = file_bytes
        msg.empty = False
        self.messages.append(msg)
        return msg

    def delete_message(self, msg_id: int):
        self.messages = [m for m in self.messages if m.id != msg_id]

    async def iter_messages(self, peer, limit=None):
        msgs = list(self.messages)
        if limit:
            msgs = msgs[:limit]
        for m in msgs:
            yield m

    async def get_messages(self, peer, ids):
        id_set = set(ids) if isinstance(ids, (list, tuple)) else {ids}
        msg_map = {m.id: m for m in self.messages}
        results = []
        for requested_id in id_set:
            results.append(msg_map.get(requested_id))
        return results if isinstance(ids, (list, tuple)) else (results[0] if results else None)

    async def download_media(self, msg, file):
        if hasattr(msg, "_bytes"):
            file.write(msg._bytes)
        return file

    async def get_entity(self, peer):
        return MagicMock()


def test_folder_event_log_recovery_without_checkpoint():
    """
    Test 5: Create a folder (TV1F create), upload into it, drop DB BEFORE any checkpoint.
    Rebuild must restore the folder and its contents.
    """
    channel = MockTelegramChannel()
    # 1. Post marker
    channel.post_text("TeleVault vault vault_123 schema 1 marker")

    # 2. Post TV1F create for folder "Invoices 2026"
    fol_id = str(uuid.uuid4())
    tv1f_data = {
        "v": 1,
        "op": "create",
        "id": fol_id,
        "name": "Invoices 2026",
        "parent_id": None,
        "ts": int(datetime.datetime.now(datetime.timezone.utc).timestamp()),
    }
    channel.post_text(f"TV1F {json.dumps(tv1f_data)}")

    # 3. Post a file uploaded into this folder
    file_id = str(uuid.uuid4())
    cap = format_caption(
        file_id=file_id,
        upload_group_id=file_id,
        part_index=1,
        total_parts=1,
        part_sha256="abc123hash",
        part_size=4096,
        total_size=4096,
        folder_id=fol_id,
        file_name="invoice_january.pdf",
    )
    channel.post_document(caption=cap, file_name="invoice_january.pdf", file_bytes=b"PDF_BYTES")

    # 4. Run rebuild (No checkpoint exists in channel)
    rebuilder = RebuildEngine(client=channel, channel_peer=1)
    state = asyncio.run(rebuilder.scan_channel(user_id=1))
    print(f"DEBUG state: total_files={state['total_files']}, missing={state['missing_files_count']}, healthy={state['healthy_files_count']}, missing_files={state['missing_files']}")

    assert state["checkpoint_loaded"] is False, "No checkpoint should have loaded"
    assert state["total_folders"] == 1, f"Expected 1 folder, found {state['total_folders']}"
    assert state["folders"][0]["name"] == "Invoices 2026"
    assert state["folders"][0]["id"] == fol_id

    assert state["total_files"] == 1
    assert state["files"][0]["name"] == "invoice_january.pdf"
    assert state["files"][0]["folder_id"] == fol_id
    print("[PASS] Folder Event Log (TV1F) successfully recovered folder and nested file without any checkpoint!")


def test_checkpoint_race_and_overlap_replay():
    """
    Test 4: High-water message id with concurrent in-flight upload during checkpoint creation.
    Replay overlap window (high_water - 500) ensures concurrent upload is never missed.
    """
    channel = MockTelegramChannel()
    channel.post_text("TeleVault vault vault_456 schema 1 marker")

    # Upload files 1..5 before checkpoint
    pre_checkpoint_files = []
    for i in range(1, 6):
        fid = str(uuid.uuid4())
        cap = format_caption(
            file_id=fid,
            upload_group_id=fid,
            part_index=1,
            total_parts=1,
            part_sha256=f"hash_{i}",
            part_size=1000,
            total_size=1000,
            file_name=f"file_{i}.txt",
        )
        msg = channel.post_document(caption=cap, file_name=f"file_{i}.txt", file_bytes=b"txt")
        pre_checkpoint_files.append((fid, msg.id, f"file_{i}.txt", f"hash_{i}"))

    # In-flight concurrent upload starts and completes with message id 7
    concurrent_fid = str(uuid.uuid4())
    concurrent_cap = format_caption(
        file_id=concurrent_fid,
        upload_group_id=concurrent_fid,
        part_index=1,
        total_parts=1,
        part_sha256="concurrent_hash",
        part_size=2000,
        total_size=2000,
        file_name="concurrent_file.txt",
    )
    concurrent_msg = channel.post_document(caption=concurrent_cap, file_name="concurrent_file.txt", file_bytes=b"txt")

    # Checkpoint snapshot was taken with high_water_message_id = 5 (pre-concurrent completion)
    checkpoint_payload = {
        "schema_version": 1,
        "vault_id": "vault_456",
        "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "high_water_message_id": 5,
        "folders": [],
        "files": [
            {
                "id": fid,
                "name": fn,
                "folder_id": None,
                "size": 1000,
                "mime_type": "text/plain",
                "sha256": hsh,
                "tg_message_id": mid,
                "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "taken_at": None,
                "deleted_at": None,
                "total_parts": 1,
                "upload_group_id": fid,
            }
            for fid, mid, fn, hsh in pre_checkpoint_files
        ],
        "parts": [],
    }

    gz_bytes = gzip.compress(json.dumps(checkpoint_payload).encode("utf-8"))
    chk_msg = channel.post_document(
        caption="TeleVault checkpoint 1",
        file_name="televault-index-1.json.gz",
        file_bytes=gz_bytes,
    )

    # Rebuild
    rebuilder = RebuildEngine(client=channel, channel_peer=1)
    state = asyncio.run(rebuilder.scan_channel(user_id=1))

    assert state["checkpoint_loaded"] is True
    # Files: 5 from checkpoint + 1 concurrent upload = 6 total healthy files
    assert state["healthy_files_count"] == 6, f"Expected 6 files, got {state['healthy_files_count']}"
    file_names = {f["name"] for f in state["files"]}
    assert "concurrent_file.txt" in file_names, "Concurrent in-flight upload was lost!"
    print("[PASS] Checkpoint race overlap window successfully recovered concurrent upload!")


def test_tv1x_permanent_delete_log():
    """
    Test 5 (part B): TV1X permanent deletion log.
    File in checkpoint gets deleted permanently via TV1X. Rebuild removes it.
    """
    channel = MockTelegramChannel()
    channel.post_text("TeleVault vault vault_789 schema 1 marker")

    del_file_id = str(uuid.uuid4())
    m_doc = channel.post_document(
        caption="sample caption",
        file_name="sensitive_doc_to_purge.pdf",
        file_bytes=b"sample",
    )

    checkpoint_payload = {
        "schema_version": 1,
        "vault_id": "vault_789",
        "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "high_water_message_id": 10,
        "folders": [],
        "files": [
            {
                "id": del_file_id,
                "name": "sensitive_doc_to_purge.pdf",
                "folder_id": None,
                "size": 5000,
                "mime_type": "application/pdf",
                "sha256": "secret_sha",
                "tg_message_id": m_doc.id,
                "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "taken_at": None,
                "deleted_at": None,
                "total_parts": 1,
                "upload_group_id": del_file_id,
            }
        ],
        "parts": [],
    }

    gz_bytes = gzip.compress(json.dumps(checkpoint_payload).encode("utf-8"))
    channel.post_document(
        caption="TeleVault checkpoint 1",
        file_name="televault-index-1.json.gz",
        file_bytes=gz_bytes,
    )

    # Now post TV1X for del_file_id
    tv1x_data = {
        "v": 1,
        "op": "hard_delete",
        "id": del_file_id,
        "ts": int(datetime.datetime.now(datetime.timezone.utc).timestamp()),
    }
    channel.post_text(f"TV1X {json.dumps(tv1x_data)}")

    rebuilder = RebuildEngine(client=channel, channel_peer=1)
    state = asyncio.run(rebuilder.scan_channel(user_id=1))

    assert state["checkpoint_loaded"] is True
    assert state["healthy_files_count"] == 0, "Purged file was not removed by TV1X replay!"
    print("[PASS] TV1X log replay successfully purged permanently deleted file!")


def test_rebuild_verification_detects_manually_deleted_telegram_message():
    """
    Test 7: Rebuild verification using batched get_messages.
    If a message was deleted in Telegram since checkpoint, it is reported as 'missing'
    and NOT resurrected into the healthy library.
    """
    channel = MockTelegramChannel()
    channel.post_text("TeleVault vault vault_101 schema 1 marker")

    live_file_id = str(uuid.uuid4())
    deleted_msg_file_id = str(uuid.uuid4())

    # Live message exists in Telegram
    m_live = channel.post_text("file content")
    # Dead message ID 999 does not exist in Telegram channel

    checkpoint_payload = {
        "schema_version": 1,
        "vault_id": "vault_101",
        "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "high_water_message_id": 20,
        "folders": [],
        "files": [
            {
                "id": live_file_id,
                "name": "healthy_file.txt",
                "folder_id": None,
                "size": 100,
                "mime_type": "text/plain",
                "sha256": "h1",
                "tg_message_id": m_live.id,
                "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "taken_at": None,
                "deleted_at": None,
                "total_parts": 1,
                "upload_group_id": live_file_id,
            },
            {
                "id": deleted_msg_file_id,
                "name": "ghost_file.txt",
                "folder_id": None,
                "size": 200,
                "mime_type": "text/plain",
                "sha256": "h2",
                "tg_message_id": 999,  # Non-existent in Telegram
                "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                "taken_at": None,
                "deleted_at": None,
                "total_parts": 1,
                "upload_group_id": deleted_msg_file_id,
            },
        ],
        "parts": [],
    }

    gz_bytes = gzip.compress(json.dumps(checkpoint_payload).encode("utf-8"))
    channel.post_document(
        caption="TeleVault checkpoint 1",
        file_name="televault-index-1.json.gz",
        file_bytes=gz_bytes,
    )

    rebuilder = RebuildEngine(client=channel, channel_peer=1)
    state = asyncio.run(rebuilder.scan_channel(user_id=1))

    assert state["checkpoint_loaded"] is True
    assert state["healthy_files_count"] == 1, f"Expected 1 healthy file, got {state['healthy_files_count']}"
    assert state["files"][0]["name"] == "healthy_file.txt"

    assert state["missing_files_count"] == 1, "Ghost file was not detected as missing!"
    assert state["missing_files"][0]["name"] == "ghost_file.txt"
    assert state["missing_files"][0]["is_missing"] is True
    assert state["missing_files"][0]["missing_reason"] == "telegram_message_deleted"
    print("[PASS] Rebuild verification correctly flagged missing Telegram message and excluded it from healthy library!")


def test_orphaned_folder_reconstructed_as_recovered():
    """
    Test 5 (part C): Files belonging to an unknown/deleted folder ID are placed into
    'Recovered / <folder_id>' and never lost.
    """
    channel = MockTelegramChannel()
    channel.post_text("TeleVault vault vault_202 schema 1 marker")

    orphan_folder_id = "d87a419c-1122-3344-5566-778899aabbcc"
    file_id = str(uuid.uuid4())
    cap = format_caption(
        file_id=file_id,
        upload_group_id=file_id,
        part_index=1,
        total_parts=1,
        part_sha256="sha_orphan",
        part_size=500,
        total_size=500,
        folder_id=orphan_folder_id,
        file_name="rescued_notes.md",
    )
    channel.post_document(caption=cap, file_name="rescued_notes.md", file_bytes=b"notes")

    rebuilder = RebuildEngine(client=channel, channel_peer=1)
    state = asyncio.run(rebuilder.scan_channel(user_id=1))

    assert state["total_files"] == 1
    assert state["total_folders"] == 1
    fol = state["folders"][0]
    assert fol["id"] == orphan_folder_id
    assert fol["name"].startswith("Recovered /")
    assert state["files"][0]["folder_id"] == orphan_folder_id
    print(f"[PASS] Orphaned files successfully grouped into synthetic folder '{fol['name']}'!")


if __name__ == "__main__":
    test_folder_event_log_recovery_without_checkpoint()
    test_checkpoint_race_and_overlap_replay()
    test_tv1x_permanent_delete_log()
    test_rebuild_verification_detects_manually_deleted_telegram_message()
    test_orphaned_folder_reconstructed_as_recovered()
    print("\nALL CHECKPOINT RACE, FOLDER EVENT LOG & REBUILD VERIFICATION TESTS PASSED!")
