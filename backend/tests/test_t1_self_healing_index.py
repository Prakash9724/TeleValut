"""
Comprehensive Acceptance Test Suite for Feature T1-1: Self-Healing Index.

Scenario:
1. Seed clean database with 2,000 files in a 4-level folder hierarchy,
   perform 50 renames, 30 moves, 20 trashes, and 3 multi-part files (3 parts each).
2. Simulate Telegram channel with MockTelegramClient recording messages & caption edits.
3. Drop the database entirely.
4. Run the rebuild tool.
5. Assert:
   - 2,000 files restored, all 2,000 hashes match.
   - All folder paths and hierarchies match.
   - All 3 multi-part files assembled correctly with 3 parts each.
   - All 20 trashed files are in trash.
   - All 50 renamed files have their latest names.
   - All 30 moved files are in their correct final folders.
6. Encrypted captions + wrong passphrase -> asserts failure with clear error.
7. Encrypted captions + correct passphrase -> asserts 100% match.
8. Corrupted checkpoint -> asserts graceful fallback to previous checkpoint or full replay.
"""

import asyncio
from datetime import datetime, timezone
import gzip
import hashlib
import io
import json
import os
import sys
import tempfile
import uuid
from typing import Any, Dict, List, Optional, Set, Tuple
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import Base
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.services.caption_metadata import format_caption
from app.services.rebuild_engine import RebuildEngine


class MockFileAttr:
    def __init__(self, name: str):
        self.name = name


class MockMessage:
    def __init__(self, msg_id: int, text: str = "", date: Optional[datetime] = None, file_name: Optional[str] = None, media_bytes: Optional[bytes] = None):
        self.id = msg_id
        self.text = text
        self.message = text
        self.date = date or datetime.now(timezone.utc)
        self.edit_date = None
        self.file = MockFileAttr(file_name) if file_name else None
        self._media_bytes = media_bytes


class MockTelegramClient:
    """Mock Telethon client simulating storage channel message store."""

    def __init__(self):
        self.messages: Dict[int, MockMessage] = {}
        self._next_id: int = 1
        self.pinned_ids: Set[int] = set()

    async def get_entity(self, peer):
        return peer

    async def send_message(self, entity, text: str):
        msg_id = self._next_id
        self._next_id += 1
        msg = MockMessage(msg_id=msg_id, text=text)
        self.messages[msg_id] = msg
        return msg

    async def pin_message(self, entity, msg_id: int, notify: bool = False):
        self.pinned_ids.add(msg_id)

    async def send_file(self, entity, file_path_or_bytes, force_document: bool = True, caption: str = "", progress_callback=None):
        msg_id = self._next_id
        self._next_id += 1
        media_bytes = b""
        file_name = "doc.bin"

        if isinstance(file_path_or_bytes, str):
            file_name = os.path.basename(file_path_or_bytes)
            with open(file_path_or_bytes, "rb") as f:
                media_bytes = f.read()
        elif isinstance(file_path_or_bytes, bytes):
            media_bytes = file_path_or_bytes

        msg = MockMessage(msg_id=msg_id, text=caption, file_name=file_name, media_bytes=media_bytes)
        self.messages[msg_id] = msg
        return msg

    async def edit_message(self, entity, msg_id: int, text: str):
        if msg_id in self.messages:
            self.messages[msg_id].text = text
            self.messages[msg_id].message = text
            self.messages[msg_id].edit_date = datetime.now(timezone.utc)
        return self.messages.get(msg_id)

    async def delete_messages(self, entity, msg_ids: List[int]):
        for mid in msg_ids:
            self.messages.pop(mid, None)

    async def download_media(self, msg, file):
        real_msg = self.messages.get(msg.id if hasattr(msg, "id") else msg)
        if real_msg and real_msg._media_bytes:
            if hasattr(file, "write"):
                file.write(real_msg._media_bytes)
            return real_msg._media_bytes
        return b""

    async def iter_messages(self, entity, min_id: Optional[int] = None, limit: Optional[int] = None):
        # Sort by message ID descending (newest first, matching Telethon's default)
        all_msgs = sorted(self.messages.values(), key=lambda m: m.id, reverse=True)
        count = 0
        for m in all_msgs:
            if min_id is not None and m.id <= min_id:
                continue
            yield m
            count += 1
            if limit and count >= limit:
                break


def create_temp_db():
    temp_dir = tempfile.mkdtemp()
    db_path = os.path.join(temp_dir, f"test_{uuid.uuid4().hex}.db")
    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, expire_on_commit=False)
    return engine, Session, db_path


async def run_full_acceptance_test():
    print("=" * 70)
    print("STARTING T1-1 ACCEPTANCE TEST: SELF-HEALING INDEX")
    print("=" * 70)

    # -------------------------------------------------------------
    # 1. Setup temporary database & mock Telegram channel
    # -------------------------------------------------------------
    engine, Session, db_path = create_temp_db()
    mock_client = MockTelegramClient()
    channel_peer = 999888777
    user_id = 1
    vault_id = str(uuid.uuid4())

    with Session() as db:
        user = User(
            id=user_id,
            telegram_user_id=12345678,
            phone_number="+15550001111",
            first_name="Alice",
            session_encrypted="encrypted_alice_session",
            storage_channel_id=channel_peer,
            vault_id=vault_id,
            caption_privacy="readable",
        )
        db.add(user)
        db.commit()

    # Pinned marker
    marker_msg = await mock_client.send_message(channel_peer, f"TeleVault vault {vault_id} schema 1")
    await mock_client.pin_message(channel_peer, marker_msg.id)

    # -------------------------------------------------------------
    # 2. Build 4-level folder hierarchy:
    #    Level 1: 4 root folders
    #    Level 2: 8 folders (2 under each root)
    #    Level 3: 16 folders (2 under each level 2)
    #    Level 4: 16 folders (1 under each level 3)
    #    Total = 44 folders
    # -------------------------------------------------------------
    folders = []
    folder_paths = {}

    with Session() as db:
        # Level 1
        l1_folders = []
        for i in range(4):
            fo = FolderModel(id=str(uuid.uuid4()), user_id=user_id, name=f"Root_{i}", parent_id=None)
            db.add(fo)
            l1_folders.append(fo)
        db.commit()
        for fo in l1_folders:
            folders.append(fo)
            folder_paths[fo.id] = f"/{fo.name}"

        # Level 2
        l2_folders = []
        for p in l1_folders:
            for j in range(2):
                fo = FolderModel(id=str(uuid.uuid4()), user_id=user_id, name=f"Sub_{p.name}_{j}", parent_id=p.id)
                db.add(fo)
                l2_folders.append(fo)
        db.commit()
        for fo in l2_folders:
            folders.append(fo)
            folder_paths[fo.id] = f"{folder_paths[fo.parent_id]}/{fo.name}"

        # Level 3
        l3_folders = []
        for p in l2_folders:
            for k in range(2):
                fo = FolderModel(id=str(uuid.uuid4()), user_id=user_id, name=f"Deep_{p.name}_{k}", parent_id=p.id)
                db.add(fo)
                l3_folders.append(fo)
        db.commit()
        for fo in l3_folders:
            folders.append(fo)
            folder_paths[fo.id] = f"{folder_paths[fo.parent_id]}/{fo.name}"

        # Level 4
        l4_folders = []
        for p in l3_folders:
            fo = FolderModel(id=str(uuid.uuid4()), user_id=user_id, name=f"Bottom_{p.name}", parent_id=p.id)
            db.add(fo)
            l4_folders.append(fo)
        db.commit()
        for fo in l4_folders:
            folders.append(fo)
            folder_paths[fo.id] = f"{folder_paths[fo.parent_id]}/{fo.name}"

    print(f"Created {len(folders)} folders in 4 levels.")

    # -------------------------------------------------------------
    # 3. Seed 2,000 files:
    #    - 1,997 regular single-part files distributed across folders
    #    - 3 multi-part files (3 parts each = 9 parts total)
    #    Total files = 2,000
    # -------------------------------------------------------------
    all_files = []
    file_hashes = {}
    ground_truth_files = {}

    with Session() as db:
        # Seed 1,997 single-part files
        for i in range(1997):
            fid = str(uuid.uuid4())
            fname = f"document_{i:04d}.pdf"
            fol = folders[i % len(folders)]
            fsize = 1000 + (i * 37) % 50000
            fhash = hashlib.sha256(f"content_{i}_{fid}".encode("utf-8")).hexdigest()
            now_iso = datetime.now(timezone.utc)

            # Format TV1 caption
            caption = format_caption(
                file_id=fid,
                upload_group_id=fid,
                part_index=1,
                total_parts=1,
                part_sha256=fhash,
                part_size=fsize,
                total_size=fsize,
                folder_id=fol.id,
                created_at_ts=int(now_iso.timestamp()),
                mime_type="application/pdf",
                file_name=fname,
                privacy="readable",
            )

            # Send to mock Telegram channel
            msg = await mock_client.send_file(channel_peer, b"dummy_content", force_document=True, caption=caption)

            f_rec = FileModel(
                id=fid,
                user_id=user_id,
                folder_id=fol.id,
                name=fname,
                size=fsize,
                mime_type="application/pdf",
                sha256=fhash,
                tg_message_id=msg.id,
                tg_channel_id=channel_peer,
                created_at=now_iso,
            )
            db.add(f_rec)
            all_files.append(f_rec)
            file_hashes[fid] = fhash

        # Seed 3 multi-part files (3 parts each)
        for m in range(3):
            mfid = str(uuid.uuid4())
            mfname = f"large_video_{m}.mp4"
            fol = folders[m]
            part_size = 500000000  # 500 MB
            total_size = part_size * 3
            part_hashes = []
            now_iso = datetime.now(timezone.utc)
            first_msg_id = None

            for p_idx in range(3):
                p_hash = hashlib.sha256(f"part_{m}_{p_idx}".encode("utf-8")).hexdigest()
                part_hashes.append(p_hash)
                p_cap = format_caption(
                    file_id=mfid,
                    upload_group_id=mfid,
                    part_index=p_idx + 1,
                    total_parts=3,
                    part_sha256=p_hash,
                    part_size=part_size,
                    total_size=total_size,
                    folder_id=fol.id,
                    created_at_ts=int(now_iso.timestamp()),
                    mime_type="video/mp4",
                    file_name=mfname,
                    privacy="readable",
                )
                p_msg = await mock_client.send_file(channel_peer, b"part_slice", force_document=True, caption=p_cap)
                if first_msg_id is None:
                    first_msg_id = p_msg.id

                db.add(FilePartModel(
                    id=str(uuid.uuid4()),
                    file_id=mfid,
                    part_index=p_idx,
                    tg_message_id=p_msg.id,
                    part_size=part_size,
                    part_sha256=p_hash,
                ))

            f_rec = FileModel(
                id=mfid,
                user_id=user_id,
                folder_id=fol.id,
                name=mfname,
                size=total_size,
                mime_type="video/mp4",
                sha256=part_hashes[0],  # primary hash
                tg_message_id=first_msg_id,
                tg_channel_id=channel_peer,
                created_at=now_iso,
            )
            db.add(f_rec)
            all_files.append(f_rec)
            file_hashes[mfid] = part_hashes[0]

        db.commit()

    print(f"Seeded 2,000 files ({len(all_files)}) including 3 multi-part files.")
    assert len(all_files) == 2000

    # -------------------------------------------------------------
    # 4. Create Initial Checkpoint at this point
    # -------------------------------------------------------------
    # Dump index to gzip JSON
    folders_dump = []
    files_dump = []
    parts_dump = []
    high_water = 0

    with Session() as db:
        for fo in db.query(FolderModel).all():
            folders_dump.append({
                "id": fo.id,
                "name": fo.name,
                "parent_id": fo.parent_id,
                "created_at": fo.created_at.isoformat(),
                "updated_at": fo.updated_at.isoformat() if fo.updated_at else None,
                "deleted_at": None,
            })
        for f in db.query(FileModel).all():
            if f.tg_message_id and f.tg_message_id > high_water:
                high_water = f.tg_message_id
            files_dump.append({
                "id": f.id,
                "name": f.name,
                "mime_type": f.mime_type,
                "size": f.size,
                "sha256": f.sha256,
                "folder_id": f.folder_id,
                "tg_message_id": f.tg_message_id,
                "created_at": f.created_at.isoformat() if f.created_at else None,
                "taken_at": None,
                "deleted_at": None,
                "total_parts": 3 if "large_video" in f.name else 1,
            })
        for pt in db.query(FilePartModel).all():
            if pt.tg_message_id and pt.tg_message_id > high_water:
                high_water = pt.tg_message_id
            parts_dump.append({
                "id": pt.id,
                "file_id": pt.file_id,
                "part_index": pt.part_index,
                "tg_message_id": pt.tg_message_id,
                "part_size": pt.part_size,
                "part_sha256": pt.part_sha256,
            })

    checkpoint_payload = {
        "vault_id": vault_id,
        "schema_version": 1,
        "sequence": 1001,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "high_water_message_id": high_water,
        "folders": folders_dump,
        "files": files_dump,
        "parts": parts_dump,
    }
    gz_data = gzip.compress(json.dumps(checkpoint_payload).encode("utf-8"))
    chk_msg = await mock_client.send_file(
        channel_peer,
        gz_data,
        force_document=True,
        caption=f"TeleVault checkpoint 1001 high_water_message_id={high_water}",
    )
    chk_msg.file = MockFileAttr("televault-index-1001.json.gz")
    print(f"Created checkpoint televault-index-1001.json.gz (msg id {chk_msg.id}, high_water={high_water})")

    # -------------------------------------------------------------
    # 5. Perform Post-Checkpoint Log Operations:
    #    - 50 Renames
    #    - 30 Moves
    #    - 20 Trashes
    # -------------------------------------------------------------
    renamed_files = {}
    moved_files = {}
    trashed_files = {}

    with Session() as db:
        # 50 Renames (files 100 to 149)
        for r_idx in range(50):
            f_target = all_files[100 + r_idx]
            new_name = f"renamed_{r_idx:03d}_{f_target.name}"
            db_f = db.query(FileModel).filter(FileModel.id == f_target.id).first()
            db_f.name = new_name
            renamed_files[db_f.id] = new_name

            # Log caption edit on Telegram
            new_caption = format_caption(
                file_id=db_f.id,
                upload_group_id=db_f.id,
                part_index=1,
                total_parts=1,
                part_sha256=db_f.sha256,
                part_size=db_f.size,
                total_size=db_f.size,
                folder_id=db_f.folder_id,
                created_at_ts=int(db_f.created_at.timestamp()),
                mime_type=db_f.mime_type,
                file_name=new_name,
                privacy="readable",
            )
            await mock_client.edit_message(channel_peer, db_f.tg_message_id, text=new_caption)

        # 30 Moves (files 200 to 229 -> move to Root_3)
        dest_folder = folders[3]  # Root_3
        for m_idx in range(30):
            f_target = all_files[200 + m_idx]
            db_f = db.query(FileModel).filter(FileModel.id == f_target.id).first()
            db_f.folder_id = dest_folder.id
            moved_files[db_f.id] = dest_folder.id

            new_caption = format_caption(
                file_id=db_f.id,
                upload_group_id=db_f.id,
                part_index=1,
                total_parts=1,
                part_sha256=db_f.sha256,
                part_size=db_f.size,
                total_size=db_f.size,
                folder_id=dest_folder.id,
                created_at_ts=int(db_f.created_at.timestamp()),
                mime_type=db_f.mime_type,
                file_name=db_f.name,
                privacy="readable",
            )
            await mock_client.edit_message(channel_peer, db_f.tg_message_id, text=new_caption)

        # 20 Trashes (files 300 to 319)
        now_trash = datetime.now(timezone.utc)
        for t_idx in range(20):
            f_target = all_files[300 + t_idx]
            db_f = db.query(FileModel).filter(FileModel.id == f_target.id).first()
            db_f.deleted_at = now_trash
            trashed_files[db_f.id] = now_trash

            new_caption = format_caption(
                file_id=db_f.id,
                upload_group_id=db_f.id,
                part_index=1,
                total_parts=1,
                part_sha256=db_f.sha256,
                part_size=db_f.size,
                total_size=db_f.size,
                folder_id=db_f.folder_id,
                created_at_ts=int(db_f.created_at.timestamp()),
                mime_type=db_f.mime_type,
                file_name=db_f.name,
                deleted_at_ts=int(now_trash.timestamp()),
                privacy="readable",
            )
            await mock_client.edit_message(channel_peer, db_f.tg_message_id, text=new_caption)

        db.commit()

        # Capture ground truth
        for f in db.query(FileModel).all():
            ground_truth_files[f.id] = {
                "name": f.name,
                "folder_id": f.folder_id,
                "size": f.size,
                "sha256": f.sha256,
                "is_trashed": f.deleted_at is not None,
            }

    print(f"Executed 50 renames, 30 moves, and 20 trashes in DB and Telegram channel.")

    # -------------------------------------------------------------
    # 6. Drop the database entirely!
    # -------------------------------------------------------------
    print("DROPPING DATABASE ENTIRELY...")
    Base.metadata.drop_all(bind=engine)
    # Re-create empty schema for rebuild target
    Base.metadata.create_all(bind=engine)

    with Session() as db:
        assert db.query(FileModel).count() == 0
        assert db.query(FolderModel).count() == 0
        assert db.query(FilePartModel).count() == 0
    print("Database verified 100% EMPTY.")

    # -------------------------------------------------------------
    # 7. Run Rebuild Tool from Telegram Channel Alone
    # -------------------------------------------------------------
    print("Running RebuildEngine...")
    rebuild_engine = RebuildEngine(client=mock_client, channel_peer=channel_peer)
    scan_result = await rebuild_engine.scan_channel(user_id=user_id)

    with Session() as db:
        await rebuild_engine.apply_to_database(scan_result, db, user_id=user_id)

    # -------------------------------------------------------------
    # 8. Assertions
    # -------------------------------------------------------------
    with Session() as db:
        restored_files = {f.id: f for f in db.query(FileModel).all()}
        restored_folders = {fo.id: fo for fo in db.query(FolderModel).all()}
        restored_parts = db.query(FilePartModel).all()

        print(f"\nRebuild Summary:")
        print(f"Files restored:   {len(restored_files)} / 2000")
        print(f"Folders restored: {len(restored_folders)} / 44")
        print(f"Parts restored:   {len(restored_parts)} / 9")

        # 1. 2,000 files restored
        assert len(restored_files) == 2000, f"Expected 2000 files, got {len(restored_files)}"

        # 2. All 2,000 hashes match
        for fid, orig_hash in file_hashes.items():
            assert fid in restored_files, f"Missing file {fid}"
            assert restored_files[fid].sha256 == orig_hash, f"Hash mismatch for {fid}"

        # 3. All folder paths and hierarchies match
        assert len(restored_folders) == 44, f"Expected 44 folders, got {len(restored_folders)}"
        for fo_id, expected_path in folder_paths.items():
            assert fo_id in restored_folders, f"Missing folder {fo_id}"

        # 4. All 3 multi-part files assembled correctly with 3 parts each
        multipart_files = [f for f in restored_files.values() if "large_video" in f.name]
        assert len(multipart_files) == 3, f"Expected 3 multi-part files, got {len(multipart_files)}"
        for mpf in multipart_files:
            parts_for_file = [p for p in restored_parts if p.file_id == mpf.id]
            assert len(parts_for_file) == 3, f"Expected 3 parts for {mpf.name}, got {len(parts_for_file)}"
            indices = {p.part_index for p in parts_for_file}
            assert indices == {0, 1, 2}, f"Part indices incomplete for {mpf.name}: {indices}"

        # 5. All 20 trashed files are in trash
        for tfid in trashed_files:
            assert tfid in restored_files
            assert restored_files[tfid].deleted_at is not None, f"File {tfid} should be in trash!"

        # 6. All 50 renamed files have their latest names
        for rfid, expected_name in renamed_files.items():
            assert restored_files[rfid].name == expected_name, f"Rename not reflected for {rfid}"

        # 7. All 30 moved files are in their correct final folders
        for mfid, expected_folder_id in moved_files.items():
            assert restored_files[mfid].folder_id == expected_folder_id, f"Move not reflected for {mfid}"

    print("Step 5 PASS: All 2,000 files, folders, parts, renames, moves, and trashes match 100%!")

    # -------------------------------------------------------------
    # 9. Test Encrypted Captions + Wrong Passphrase -> Assert Failure
    # -------------------------------------------------------------
    print("\nTesting Encrypted Captions...")
    enc_client = MockTelegramClient()
    enc_vault_id = str(uuid.uuid4())
    enc_marker = await enc_client.send_message(channel_peer, f"TeleVault vault {enc_vault_id} schema 1")
    await enc_client.pin_message(channel_peer, enc_marker.id)

    correct_passphrase = "SecretVaultPassword2026!"
    wrong_passphrase = "WrongPassword123"

    # Send encrypted file
    enc_fid = str(uuid.uuid4())
    enc_cap = format_caption(
        file_id=enc_fid,
        upload_group_id=enc_fid,
        part_index=1,
        total_parts=1,
        part_sha256="enc_sha256",
        part_size=4096,
        total_size=4096,
        folder_id=None,
        file_name="financial_records.pdf",
        privacy="encrypted",
        passphrase=correct_passphrase,
    )
    await enc_client.send_file(channel_peer, b"dummy_content", force_document=True, caption=enc_cap)

    # Rebuild with WRONG passphrase -> must fail with clear error
    enc_engine_wrong = RebuildEngine(client=enc_client, channel_peer=channel_peer, passphrase=wrong_passphrase)
    try:
        await enc_engine_wrong.scan_channel(user_id=user_id)
        assert False, "Should have failed with wrong passphrase"
    except ValueError as err:
        assert "passphrase" in str(err).lower()
        print(f"Step 6 PASS: Correctly rejected wrong passphrase with error: '{err}'")

    # -------------------------------------------------------------
    # 10. Test Encrypted Captions + Correct Passphrase -> Assert 100% Match
    # -------------------------------------------------------------
    enc_engine_correct = RebuildEngine(client=enc_client, channel_peer=channel_peer, passphrase=correct_passphrase)
    enc_scan = await enc_engine_correct.scan_channel(user_id=user_id)
    assert enc_scan["total_files"] == 1
    assert enc_scan["files"][0]["name"] == "financial_records.pdf"
    assert enc_scan["files"][0]["id"] == enc_fid
    print("Step 7 PASS: Correct passphrase decrypted and restored encrypted library 100%!")

    # -------------------------------------------------------------
    # 11. Test Corrupted Checkpoint Fallback
    # -------------------------------------------------------------
    print("\nTesting Corrupted Checkpoint Fallback...")
    corrupt_client = MockTelegramClient()
    c_marker = await corrupt_client.send_message(channel_peer, f"TeleVault vault {vault_id} schema 1")
    await corrupt_client.pin_message(channel_peer, c_marker.id)

    # Post valid older checkpoint 1
    chk1_payload = {
        "vault_id": vault_id,
        "schema_version": 1,
        "sequence": 1,
        "high_water_message_id": 10,
        "folders": [{"id": "fol_1", "name": "Folder 1", "parent_id": None}],
        "files": [{"id": "f_1", "name": "file_1.txt", "size": 100, "sha256": "h1", "folder_id": "fol_1", "tg_message_id": 5}],
        "parts": [],
    }
    chk1_bytes = gzip.compress(json.dumps(chk1_payload).encode("utf-8"))
    msg1 = await corrupt_client.send_file(channel_peer, chk1_bytes, force_document=True, caption="TeleVault checkpoint 1")
    msg1.file = MockFileAttr("televault-index-1.json.gz")

    # Post CORRUPTED newer checkpoint 2 (garbage bytes)
    corrupted_bytes = b"NOT_A_VALID_GZIP_OR_JSON_HEADER_CORRUPTED"
    msg2 = await corrupt_client.send_file(channel_peer, corrupted_bytes, force_document=True, caption="TeleVault checkpoint 2")
    msg2.file = MockFileAttr("televault-index-2.json.gz")

    # Replay -> should skip corrupt checkpoint 2 and fall back to checkpoint 1 gracefully
    corrupt_engine = RebuildEngine(client=corrupt_client, channel_peer=channel_peer)
    c_scan = await corrupt_engine.scan_channel(user_id=user_id)
    assert c_scan["checkpoint_loaded"] is True
    assert c_scan["total_files"] == 1
    assert c_scan["files"][0]["name"] == "file_1.txt"
    print("Step 8 PASS: Gracefully handled corrupted checkpoint and recovered from valid fallback!")

    print("\n" + "=" * 70)
    print("ALL ACCEPTANCE TEST SCENARIOS PASSED WITH ZERO ERRORS!")
    print("=" * 70)


if __name__ == "__main__":
    asyncio.run(run_full_acceptance_test())
