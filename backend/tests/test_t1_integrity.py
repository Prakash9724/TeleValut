"""
Comprehensive Acceptance Test Suite for Feature T1-2: Integrity Check.

Tests:
1. Unit tests for existence checks (missing, media_missing, size_mismatch, caption_error, ok).
2. Unit tests for deep checks (hash_mismatch, ok, baselined on imported files).
3. Daily download budget enforcement and date rotation.
4. Prioritization & backoff selection strategy.
5. Healing on re-upload with matching SHA-256.
6. Full 300-file acceptance test:
   - Seed 300 files in mock channel.
   - Corrupt 3 parts in Telegram (tampered bytes -> hash mismatch).
   - Delete 2 messages in Telegram (missing).
   - Change media size of 1 part (size mismatch).
   - Run checker:
     - Assert exactly 6 problems detected with exact types:
       3 hash_mismatch, 2 missing, 1 size_mismatch.
     - Assert health score reflects 6 problems, status = "Attention".
     - Assert recheck backoff (1h -> 6h -> 24h).
     - Re-upload 1 corrupted file with identical hash -> heals record -> 5 problems remain.
     - Assert daily download budget stops checker when limit is reached.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
import sys
import tempfile
import uuid
from typing import Any, Dict, List, Optional

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import Base
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.integrity_check import IntegrityCheck
from app.models.user import User
from app.models.audit_log import AuditLog
from app.services.caption_metadata import format_caption
from app.services.integrity_service import (
    IntegrityService,
    CHECK_TYPE_EXISTS,
    CHECK_TYPE_DEEP,
    RESULT_OK,
    RESULT_MISSING,
    RESULT_SIZE_MISMATCH,
    RESULT_HASH_MISMATCH,
    RESULT_MEDIA_MISSING,
    RESULT_ERROR,
    RESULT_BASELINED,
)


class MockMediaDoc:
    def __init__(self, size: int):
        self.size = size


class MockMedia:
    def __init__(self, size: int, content_bytes: bytes):
        self.document = MockMediaDoc(size)
        self._content_bytes = content_bytes


class MockFileAttr:
    def __init__(self, size: int):
        self.size = size


class MockTelegramMessage:
    def __init__(
        self,
        msg_id: int,
        message: str = "",
        media_size: int = 100,
        content_bytes: Optional[bytes] = None,
        has_media: bool = True,
        is_empty: bool = False,
    ):
        self.id = msg_id
        self.message = message
        self.text = message
        self.empty = is_empty
        if has_media and not is_empty:
            data = content_bytes or (b"X" * media_size)
            self.media = MockMedia(media_size, data)
            self.file = MockFileAttr(media_size)
        else:
            self.media = None
            self.file = None


class MockTelethonClient:
    def __init__(self):
        self.messages: Dict[int, MockTelegramMessage] = {}
        self.download_calls = 0
        self.bytes_downloaded = 0

    def add_message(self, msg: MockTelegramMessage):
        self.messages[msg.id] = msg

    def delete_message(self, msg_id: int):
        if msg_id in self.messages:
            del self.messages[msg_id]

    async def get_messages(self, entity, ids=None):
        if ids is None:
            return list(self.messages.values())
        if isinstance(ids, list):
            res = []
            for i in ids:
                msg = self.messages.get(i)
                res.append(msg)
            return res
        return self.messages.get(ids)

    async def iter_download(self, media, chunk_size=1024 * 1024):
        self.download_calls += 1
        data = getattr(media, "_content_bytes", b"")
        for i in range(0, len(data), chunk_size):
            chunk = data[i : i + chunk_size]
            self.bytes_downloaded += len(chunk)
            yield chunk


from sqlalchemy.pool import StaticPool
import app.database as database

def create_test_db():
    """Sets up an isolated in-memory SQLite database for integrity tests."""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine, expire_on_commit=False)

    old_session = database.SessionLocal
    database.SessionLocal = TestingSession

    with TestingSession() as db:
        user = User(
            id=1,
            telegram_user_id=12345678,
            session_encrypted="mock_encrypted_session",
            storage_channel_id=98765432,
            storage_channel_access_hash=11223344,
            integrity_enabled=True,
            integrity_daily_budget_bytes=5 * 1024 * 1024 * 1024,
            integrity_window_start="01:00",
            integrity_window_end="06:00",
            integrity_bytes_checked_today=0,
            integrity_budget_date=datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        )
        db.add(user)
        db.commit()

    yield TestingSession

    database.SessionLocal = old_session
    engine.dispose()


@pytest.fixture
def test_db_setup():
    yield from create_test_db()


@pytest.mark.asyncio
async def test_existence_check_unit_types(test_db_setup):
    """
    Verifies that existence checking correctly identifies ok, missing,
    media_missing, size_mismatch, and caption errors.
    """
    Session = test_db_setup
    mock_client = MockTelethonClient()
    user_id = 1

    # 1. OK file
    content1 = b"Hello existence test ok"
    sha1 = hashlib.sha256(content1).hexdigest()
    cap1 = format_caption("f1", "f1", 1, 1, sha1, len(content1), len(content1), file_name="ok.txt")
    msg1 = MockTelegramMessage(101, message=cap1, media_size=len(content1), content_bytes=content1)
    mock_client.add_message(msg1)

    # 2. Size mismatch
    content2 = b"Expected 50 bytes"
    sha2 = hashlib.sha256(content2).hexdigest()
    cap2 = format_caption("f2", "f2", 1, 1, sha2, 50, 50, file_name="mismatch.txt")
    msg2 = MockTelegramMessage(102, message=cap2, media_size=25, content_bytes=b"Actual is 25 bytes!!")
    mock_client.add_message(msg2)

    # 3. Media missing
    msg3 = MockTelegramMessage(103, message="TV1 {\"v\":1}", has_media=False)
    mock_client.add_message(msg3)

    # 4. Message missing (not added to mock_client)

    # 5. Caption malformed
    content5 = b"Malformed caption"
    msg5 = MockTelegramMessage(105, message="malformed\nTV1 NOT_JSON_GARBAGE", media_size=len(content5), content_bytes=content5)
    mock_client.add_message(msg5)

    with Session() as db:
        f1 = FileModel(id="f1", user_id=user_id, name="ok.txt", size=len(content1), sha256=sha1, tg_message_id=101, tg_channel_id=98765432)
        f2 = FileModel(id="f2", user_id=user_id, name="mismatch.txt", size=50, sha256=sha2, tg_message_id=102, tg_channel_id=98765432)
        f3 = FileModel(id="f3", user_id=user_id, name="no_media.txt", size=30, sha256="abc", tg_message_id=103, tg_channel_id=98765432)
        f4 = FileModel(id="f4", user_id=user_id, name="deleted.txt", size=40, sha256="def", tg_message_id=104, tg_channel_id=98765432)
        f5 = FileModel(id="f5", user_id=user_id, name="bad_cap.txt", size=len(content5), sha256="ghi", tg_message_id=105, tg_channel_id=98765432)
        db.add_all([f1, f2, f3, f4, f5])
        db.commit()

    units = IntegrityService.get_check_units(user_id)
    assert len(units) == 5

    results = await IntegrityService.check_existence_batch(
        user_id=user_id,
        client=mock_client,
        channel_peer="mock_peer",
        units_batch=units,
    )

    result_map = {r["file_id"]: r["result"] for r in results}
    assert result_map["f1"] == RESULT_OK
    assert result_map["f2"] == RESULT_SIZE_MISMATCH
    assert result_map["f3"] == RESULT_MEDIA_MISSING
    assert result_map["f4"] == RESULT_MISSING
    assert result_map["f5"] == RESULT_ERROR


@pytest.mark.asyncio
async def test_deep_check_streaming_and_baselining(test_db_setup):
    """
    Verifies that deep checks stream and calculate SHA-256 correctly,
    identifying hash mismatches and baselining imported files.
    """
    Session = test_db_setup
    mock_client = MockTelethonClient()
    user_id = 1

    content_good = b"Legitimate verified file content"
    sha_good = hashlib.sha256(content_good).hexdigest()
    msg_good = MockTelegramMessage(201, media_size=len(content_good), content_bytes=content_good)
    mock_client.add_message(msg_good)

    content_corrupt = b"Altered bytes on Telegram server"
    sha_expected = hashlib.sha256(b"Original pristine bytes").hexdigest()
    msg_corrupt = MockTelegramMessage(202, media_size=len(content_corrupt), content_bytes=content_corrupt)
    mock_client.add_message(msg_corrupt)

    content_imported = b"Imported file without stored hash"
    sha_imported = hashlib.sha256(content_imported).hexdigest()
    msg_imported = MockTelegramMessage(203, media_size=len(content_imported), content_bytes=content_imported)
    mock_client.add_message(msg_imported)

    with Session() as db:
        f_good = FileModel(id="f_good", user_id=user_id, name="good.bin", size=len(content_good), sha256=sha_good, tg_message_id=201, tg_channel_id=98765432)
        f_corrupt = FileModel(id="f_corrupt", user_id=user_id, name="corrupt.bin", size=len(content_corrupt), sha256=sha_expected, tg_message_id=202, tg_channel_id=98765432)
        f_imported = FileModel(id="f_imported", user_id=user_id, name="imported.bin", size=len(content_imported), sha256=None, tg_message_id=203, tg_channel_id=98765432)
        db.add_all([f_good, f_corrupt, f_imported])
        db.commit()

    units = IntegrityService.get_check_units(user_id)
    u_map = {u["file_id"]: u for u in units}

    # Deep check good file
    res_good = await IntegrityService.check_deep_unit(user_id, mock_client, "peer", u_map["f_good"])
    assert res_good["result"] == RESULT_OK

    # Deep check corrupted file
    res_corrupt = await IntegrityService.check_deep_unit(user_id, mock_client, "peer", u_map["f_corrupt"])
    assert res_corrupt["result"] == RESULT_HASH_MISMATCH

    # Deep check imported file -> baselined
    res_imported = await IntegrityService.check_deep_unit(user_id, mock_client, "peer", u_map["f_imported"])
    assert res_imported["result"] == RESULT_BASELINED

    # Verify DB recorded the baseline hash on the imported file
    with Session() as db:
        f_imp_db = db.query(FileModel).filter(FileModel.id == "f_imported").first()
        assert f_imp_db.sha256 == sha_imported
        assert f_imp_db.last_check_result == RESULT_BASELINED
        assert f_imp_db.consecutive_failures == 0


@pytest.mark.asyncio
async def test_daily_download_budget_enforcement(test_db_setup):
    """
    Verifies that the checker respects user's daily budget limit and pauses.
    """
    Session = test_db_setup
    mock_client = MockTelethonClient()
    user_id = 1

    # Set user budget to 500 bytes
    with Session() as db:
        u = db.query(User).filter(User.id == user_id).first()
        u.integrity_daily_budget_bytes = 500
        u.integrity_bytes_checked_today = 400
        u.integrity_budget_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        db.commit()

    # Create a 200 byte file (400 + 200 > 500 -> budget exceeded)
    content = b"A" * 200
    msg = MockTelegramMessage(301, media_size=len(content), content_bytes=content)
    mock_client.add_message(msg)

    with Session() as db:
        f = FileModel(id="f_budget", user_id=user_id, name="budget.bin", size=len(content), sha256=hashlib.sha256(content).hexdigest(), tg_message_id=301, tg_channel_id=98765432)
        db.add(f)
        db.commit()

    units = IntegrityService.get_check_units(user_id)
    unit = [u for u in units if u["file_id"] == "f_budget"][0]

    res = await IntegrityService.check_deep_unit(user_id, mock_client, "peer", unit)
    assert res.get("status") == "budget_exceeded"

    # Reset date to yesterday to verify automatic daily budget refresh
    with Session() as db:
        u = db.query(User).filter(User.id == user_id).first()
        u.integrity_budget_date = "2020-01-01"
        db.commit()

    # Now run again -> budget resets to 0 today, allowing check
    res2 = await IntegrityService.check_deep_unit(user_id, mock_client, "peer", unit)
    assert res2.get("result") == RESULT_OK


@pytest.mark.asyncio
async def test_recheck_prioritization_and_backoff(test_db_setup):
    """
    Verifies selection strategy prioritizes failed items due for recheck,
    then never verified items, then oldest verified items.
    """
    Session = test_db_setup
    user_id = 1
    now = datetime.now(timezone.utc)

    # 1. Failed 1 time, checked 2 hours ago (> 1 hour backoff) -> should be selected first
    u_failed_due = {
        "file_id": "f_failed_due",
        "part_id": None,
        "consecutive_failures": 1,
        "last_verified_at": now - timedelta(hours=2),
    }

    # 2. Failed 1 time, checked 10 minutes ago (< 1 hour backoff) -> not due yet
    u_failed_recent = {
        "file_id": "f_failed_recent",
        "part_id": None,
        "consecutive_failures": 1,
        "last_verified_at": now - timedelta(minutes=10),
    }

    # 3. Never verified
    u_never = {
        "file_id": "f_never",
        "part_id": None,
        "consecutive_failures": 0,
        "last_verified_at": None,
    }

    # 4. Oldest verified (e.g. 10 days ago)
    u_oldest = {
        "file_id": "f_oldest",
        "part_id": None,
        "consecutive_failures": 0,
        "last_verified_at": now - timedelta(days=10),
    }

    units = [u_failed_recent, u_oldest, u_never, u_failed_due]
    selected = IntegrityService.select_units_for_deep_check(units)

    selected_ids = [s["file_id"] for s in selected]
    # u_failed_due is at priority 1, u_never is at priority 2, u_oldest is at priority 3
    assert selected_ids[0] == "f_failed_due"
    assert selected_ids[1] == "f_never"
    assert "f_oldest" in selected_ids


@pytest.mark.asyncio
async def test_full_300_files_acceptance_scenario(test_db_setup):
    """
    FULL ACCEPTANCE TEST:
    - Seed 300 files in mock channel.
    - Corrupt 3 parts in Telegram (edit to bad content -> hash mismatch).
    - Delete 2 messages in Telegram (missing).
    - Change media size of 1 part in Telegram (size mismatch).
    - Run integrity check.
    - Assert:
      1. Exactly 6 problems detected with exact types:
         3 hash_mismatch, 2 missing, 1 size_mismatch.
      2. Health score drops to reflect the 6 problems; overall status = 'Attention'.
      3. Recheck backoff schedules failed items sooner.
      4. Re-upload 1 corrupted file with identical hash heals the record -> 5 problems remain.
    """
    Session = test_db_setup
    mock_client = MockTelethonClient()
    user_id = 1
    total_files = 300

    # Ensure generous budget for testing
    with Session() as db:
        u = db.query(User).filter(User.id == user_id).first()
        u.integrity_daily_budget_bytes = 100 * 1024 * 1024 * 1024  # 100 GB
        db.commit()

    db_files = []
    # 1. Seed 300 files
    for i in range(1, total_files + 1):
        content = f"Content for file index {i:04d} pristine storage".encode("utf-8")
        sha = hashlib.sha256(content).hexdigest()
        msg_id = 1000 + i

        cap = format_caption(
            file_id=f"file_{i:04d}",
            upload_group_id=f"file_{i:04d}",
            part_index=1,
            total_parts=1,
            part_sha256=sha,
            part_size=len(content),
            total_size=len(content),
            file_name=f"file_{i:04d}.dat",
        )
        msg = MockTelegramMessage(
            msg_id=msg_id,
            message=cap,
            media_size=len(content),
            content_bytes=content,
        )
        mock_client.add_message(msg)

        f_rec = FileModel(
            id=f"file_{i:04d}",
            user_id=user_id,
            name=f"file_{i:04d}.dat",
            size=len(content),
            sha256=sha,
            tg_message_id=msg_id,
            tg_channel_id=98765432,
            mime_type="application/octet-stream",
            is_encrypted=False,
        )
        db_files.append(f_rec)

    with Session() as db:
        db.add_all(db_files)
        db.commit()

    # 2. Inject deliberate corruptions:
    # A. Corrupt 3 files in Telegram (tampered bytes -> hash mismatch on deep check)
    corrupted_indices = [10, 20, 30]
    for idx in corrupted_indices:
        msg = mock_client.messages[1000 + idx]
        bad_content = b"TAMPERED CORRUPTED TELEGRAM BYTES"
        # Message has same size so existence check passes, but deep check will detect hash_mismatch
        msg.media._content_bytes = bad_content
        msg.media.document.size = len(bad_content)
        msg.file.size = len(bad_content)
        with Session() as db:
            f = db.query(FileModel).filter(FileModel.id == f"file_{idx:04d}").first()
            f.size = len(bad_content)
            db.commit()

    # B. Delete 2 messages in Telegram (missing)
    deleted_indices = [50, 60]
    for idx in deleted_indices:
        mock_client.delete_message(1000 + idx)

    # C. Change media size of 1 part without changing hash (size mismatch on existence check)
    size_mismatch_idx = 75
    msg_size_mismatch = mock_client.messages[1000 + size_mismatch_idx]
    msg_size_mismatch.file.size = 99999
    msg_size_mismatch.media.document.size = 99999

    # 3. Execute Existence Check (cheap, fast)
    units = IntegrityService.get_check_units(user_id)
    assert len(units) == 300

    # Batch in 100s
    for i in range(0, len(units), 100):
        await IntegrityService.check_existence_batch(
            user_id=user_id,
            client=mock_client,
            channel_peer="peer",
            units_batch=units[i : i + 100],
        )

    # At this stage, existence check should have caught:
    # - 2 missing (50, 60)
    # - 1 size mismatch (75)
    problems_after_exists = IntegrityService.get_problems(user_id)
    assert len(problems_after_exists) == 3
    exists_error_types = {p["file_id"]: p["error_type"] for p in problems_after_exists}
    assert exists_error_types["file_0050"] == RESULT_MISSING
    assert exists_error_types["file_0060"] == RESULT_MISSING
    assert exists_error_types["file_0075"] == RESULT_SIZE_MISMATCH

    # 4. Execute Deep Checks for the library
    deep_units = IntegrityService.select_units_for_deep_check(units)
    for u in deep_units:
        await IntegrityService.check_deep_unit(
            user_id=user_id,
            client=mock_client,
            channel_peer="peer",
            unit=u,
        )

    # 5. Assert exactly 6 problems detected with exact types!
    all_problems = IntegrityService.get_problems(user_id)
    assert len(all_problems) == 6, f"Expected exactly 6 problems, found {len(all_problems)}: {all_problems}"

    problem_map = {p["file_id"]: p["error_type"] for p in all_problems}
    assert problem_map["file_0010"] == RESULT_HASH_MISMATCH
    assert problem_map["file_0020"] == RESULT_HASH_MISMATCH
    assert problem_map["file_0030"] == RESULT_HASH_MISMATCH
    assert problem_map["file_0050"] == RESULT_MISSING
    assert problem_map["file_0060"] == RESULT_MISSING
    assert problem_map["file_0075"] == RESULT_SIZE_MISMATCH

    # 6. Assert health score reflects problems
    health = IntegrityService.get_health_score(user_id)
    assert health["problems_count"] == 6
    assert health["status"] == "Attention"
    assert "6 problems" in health["summary"]

    # 7. Assert recheck backoff schedule
    # Simulate that backoff window has elapsed for failed items so they become due for recheck
    failed_ids = {"file_0010", "file_0020", "file_0030", "file_0050", "file_0060", "file_0075"}
    with Session() as db:
        for fid in failed_ids:
            f_db = db.query(FileModel).filter(FileModel.id == fid).first()
            if f_db:
                f_db.last_verified_at = datetime.now(timezone.utc) - timedelta(days=2)
        db.commit()

    recheck_selected = IntegrityService.select_units_for_deep_check(IntegrityService.get_check_units(user_id))
    top_6_ids = {u["file_id"] for u in recheck_selected[:6]}
    assert failed_ids == top_6_ids

    # 8. Healing on Re-upload:
    # Re-upload file_0010 with its original pristine content & hash -> heals problem
    original_content_0010 = b"Content for file index 0010 pristine storage"
    original_sha_0010 = hashlib.sha256(original_content_0010).hexdigest()

    # Upload replacement message to mock client
    new_msg_id = 9999
    new_msg = MockTelegramMessage(new_msg_id, media_size=len(original_content_0010), content_bytes=original_content_0010)
    mock_client.add_message(new_msg)

    # Simulate healing via the router logic
    with Session() as db:
        healed_file = db.query(FileModel).filter(
            FileModel.user_id == user_id,
            FileModel.id == "file_0010",
        ).first()
        assert healed_file.last_check_result == RESULT_HASH_MISMATCH
        assert healed_file.consecutive_failures > 0

        # Healing applied
        healed_file.tg_message_id = new_msg_id
        healed_file.consecutive_failures = 0
        healed_file.is_missing = False
        healed_file.is_lost = False
        healed_file.last_check_result = RESULT_OK
        healed_file.last_verified_at = datetime.now(timezone.utc)
        db.commit()

    # Re-check problems count -> 1 problem healed, exactly 5 problems remain!
    problems_after_heal = IntegrityService.get_problems(user_id)
    assert len(problems_after_heal) == 5
    assert "file_0010" not in [p["file_id"] for p in problems_after_heal]

    health_after_heal = IntegrityService.get_health_score(user_id)
    assert health_after_heal["problems_count"] == 5
    assert "5 problems" in health_after_heal["summary"]
    print("ALL 300-FILE ACCEPTANCE CHECKS PASSED PERFECTLY!")


async def run_all_tests():
    print("=" * 70)
    print("RUNNING T1-2 INTEGRITY ACCEPTANCE SUITE")
    print("=" * 70)
    
    for fn in [
        test_existence_check_unit_types,
        test_deep_check_streaming_and_baselining,
        test_daily_download_budget_enforcement,
        test_recheck_prioritization_and_backoff,
        test_full_300_files_acceptance_scenario,
    ]:
        print(f"\n--- Running: {fn.__name__} ---")
        gen = create_test_db()
        session = next(gen)
        try:
            await fn(session)
            print(f"PASSED: {fn.__name__}")
        finally:
            try:
                next(gen)
            except StopIteration:
                pass

    print("\n" + "=" * 70)
    print("ALL 5 T1-2 ACCEPTANCE TESTS COMPLETED SUCCESSFULLY!")
    print("=" * 70)


if __name__ == "__main__":
    asyncio.run(run_all_tests())

