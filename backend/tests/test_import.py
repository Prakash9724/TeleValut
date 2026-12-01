from datetime import datetime, timezone
import os
import sys
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, init_db
from app.models.user import User
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.import_source import ImportSource
from app.schemas.import_source import (
    CategoryCount,
    ChannelDiscoveryItem,
    ImportConnectRequest,
    ImportJobProgress,
    ImportSourceResponse,
    ImportStartRequest,
    ScanPreviewResponse,
    SyncResponse,
)
from app.services.import_manager import (
    _categorize_message,
    _detect_split_archive,
    _get_filename_for_message,
    _sanitize_filename,
    _import_jobs,
    get_import_job,
    pause_import_job,
    resume_import_job,
    cancel_import_job,
)

init_db()


def test_filename_helpers():
    # Sanitization
    assert _sanitize_filename("valid_name.pdf") == "valid_name.pdf"
    assert ":" not in _sanitize_filename("invalid:name?.jpg")
    assert "/" not in _sanitize_filename("folder/name\\test.png")

    # Split archive detection
    assert _detect_split_archive("archive.part01.rar") is True
    assert _detect_split_archive("archive.part1.rar") is True
    assert _detect_split_archive("backup.001") is True
    assert _detect_split_archive("large_file.z01") is True
    assert _detect_split_archive("large_file.r00") is True
    assert _detect_split_archive("archive.7z.001") is True
    assert _detect_split_archive("normal_file.zip") is False
    assert _detect_split_archive("document.pdf") is False


def test_categorization_and_names():
    class DummyDate:
        def strftime(self, fmt):
            return "2024-03-12 10-00-00"

    class DummyPhoto:
        sizes = [type("Size", (), {"w": 800, "h": 600, "size": 150000})()]

    class DummyMsg:
        photo = DummyPhoto()
        document = None
        text = "Beach sunset with friends"
        date = DummyDate()

    msg = DummyMsg()
    cat, mime, size, w, h, dur, doc_id = _categorize_message(msg)
    assert cat == "photos"
    assert mime == "image/jpeg"
    assert w == 800
    assert h == 600

    # Default name
    name_default = _get_filename_for_message(msg, cat, mime, use_caption_as_name=False)
    assert name_default == "Photo 2024-03-12 10-00-00.jpg"

    # Caption as name
    name_caption = _get_filename_for_message(msg, cat, mime, use_caption_as_name=True)
    assert name_caption == "Beach sunset with friends.jpg"


def test_schemas():
    channel = ChannelDiscoveryItem(
        id=123456,
        title="Sample Channel",
        username="sample_ch",
        participants_count=50,
        is_creator=True,
        is_admin=True,
        is_connected=False
    )
    assert channel.id == 123456
    assert channel.title == "Sample Channel"
    assert channel.type == "channel"

    scan_resp = ScanPreviewResponse(
        source_id="src_123",
        total_messages=100,
        total_media=45,
        total_bytes=1048576,
        categories={"photos": CategoryCount(count=30, bytes=500000)},
        non_media_count=55,
        already_indexed_count=5
    )
    assert scan_resp.total_media == 45
    assert scan_resp.categories["photos"].count == 30

    progress = ImportJobProgress(
        job_id="job_abc",
        source_id="src_123",
        status="running",
        total=50,
        processed=25,
        imported=20,
        skipped=5
    )
    assert progress.status == "running"
    assert progress.imported == 20


def test_job_state_controls():
    job_id = "test_job_ctrl_999"
    _import_jobs[job_id] = {
        "job_id": job_id,
        "source_id": "src_ctrl",
        "status": "running",
        "total": 100,
        "processed": 10,
        "imported": 10,
        "skipped": 0,
        "errors": 0,
        "current_file_name": "test.png",
        "eta_seconds": 15.0,
        "_control": "run"
    }

    assert get_import_job(job_id) is not None
    assert pause_import_job(job_id) is True
    assert _import_jobs[job_id]["_control"] == "pause"

    assert resume_import_job(job_id) is True
    assert _import_jobs[job_id]["_control"] == "run"

    assert cancel_import_job(job_id) is True
    assert _import_jobs[job_id]["_control"] == "cancel"

    del _import_jobs[job_id]


def test_import_source_db_and_deduplication():
    db = SessionLocal()
    test_tg_id = 777666555
    user = db.query(User).filter(User.telegram_user_id == test_tg_id).first()
    if not user:
        user = User(
            telegram_user_id=test_tg_id,
            phone_number="+917776665555",
            first_name="ImportTester2",
            username="import_tester_2",
            session_encrypted="dummy_session_enc",
            storage_channel_id=12345678,
            is_premium=False
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    channel_id = -1009876543210
    source = db.query(ImportSource).filter(
        ImportSource.user_id == user.id,
        ImportSource.tg_channel_id == channel_id
    ).first()
    if not source:
        source = ImportSource(
            user_id=user.id,
            tg_channel_id=channel_id,
            title="Dedupe Channel",
            username="dedupe_ch",
            status="idle",
            destination="by_year_month",
            auto_sync="off"
        )
        db.add(source)
        db.commit()
        db.refresh(source)

    msg_id = 999111
    # Check if duplicate file already exists
    existing = db.query(FileModel).filter(
        FileModel.user_id == user.id,
        FileModel.tg_channel_id == channel_id,
        FileModel.tg_message_id == msg_id
    ).first()
    if not existing:
        file_rec = FileModel(
            user_id=user.id,
            name="imported_unique.jpg",
            size=12000,
            mime_type="image/jpeg",
            tg_channel_id=channel_id,
            tg_message_id=msg_id,
            source="imported",
            is_compressed_photo=True,
            sha256=None
        )
        db.add(file_rec)
        db.commit()
        db.refresh(file_rec)

        part_rec = FilePartModel(
            file_id=file_rec.id,
            part_index=0,
            tg_message_id=msg_id,
            part_size=12000
        )
        db.add(part_rec)
        db.commit()
    else:
        file_rec = existing

    # Verify sha256 is null as expected for imported file
    assert file_rec.sha256 is None
    assert file_rec.source == "imported"
    assert file_rec.is_compressed_photo is True

    # Check deduplication query: only 1 file with this (tg_channel_id, tg_message_id) exists
    count = db.query(FileModel).filter(
        FileModel.user_id == user.id,
        FileModel.tg_channel_id == channel_id,
        FileModel.tg_message_id == msg_id
    ).count()
    assert count == 1

    # Cleanup
    db.delete(file_rec)
    db.delete(source)
    db.commit()
    db.close()
