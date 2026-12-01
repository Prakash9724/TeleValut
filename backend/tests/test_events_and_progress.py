import asyncio
import os
import sys
import json
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.main import app
from app.database import init_db, SessionLocal
from app.models.user import User
from app.models.file import File as FileModel
from app.models.import_source import ImportSource
from app.models.import_job import ImportJob
from app.services.crypto import create_access_token, encrypt_session
from app.services.sse_manager import sse_manager
from app.routers.uploads import _active_uploads

init_db()
client = TestClient(app)


@pytest.fixture
def auth_user():
    db = SessionLocal()
    test_tg_id = 888777666
    user = db.query(User).filter(User.telegram_user_id == test_tg_id).first()
    if not user:
        user = User(
            telegram_user_id=test_tg_id,
            phone_number="+918887776660",
            first_name="ProgressTester",
            username="progresstester",
            session_encrypted=encrypt_session("dummy_progress_session"),
            storage_channel_id=98765432,
            is_premium=False
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    token = create_access_token(data={"sub": str(user.id), "tg_id": user.telegram_user_id})
    user_id = user.id
    db.close()

    yield {"user_id": user_id, "token": token, "tg_id": test_tg_id}

    # Teardown
    cleanup_db = SessionLocal()
    u = cleanup_db.query(User).filter(User.id == user_id).first()
    if u:
        cleanup_db.query(FileModel).filter(FileModel.user_id == user_id).delete()
        cleanup_db.query(ImportJob).filter(ImportJob.user_id == user_id).delete()
        cleanup_db.query(ImportSource).filter(ImportSource.user_id == user_id).delete()
        cleanup_db.delete(u)
        cleanup_db.commit()
    cleanup_db.close()


def test_events_endpoint_requires_auth():
    """GET /events and /api/events must return 401 without token."""
    res1 = client.get("/events")
    assert res1.status_code == 401

    res2 = client.get("/api/events")
    assert res2.status_code == 401


def test_sse_manager_ring_buffer_and_replay(auth_user):
    """Verify SSEManager assigns monotonic IDs and replays missed events on Last-Event-ID."""
    user_id = auth_user["user_id"]

    async def run_test():
        # Broadcast 5 events
        for i in range(1, 6):
            await sse_manager.broadcast(
                user_id,
                "upload.progress",
                {"type": "upload.progress", "index": i, "val": i * 20}
            )

        channel = sse_manager._ensure_channel(user_id)
        assert len(channel._ring) == 5

        # Check sequence numbers are strictly monotonic
        seqs = [item[0] for item in channel._ring]
        assert seqs == sorted(seqs)
        assert len(set(seqs)) == 5

        # Replay events after seqs[2] -> should get the last 2 events
        frames = list(sse_manager.replay(user_id, seqs[2]))
        assert len(frames) == 2
        assert f"id: {seqs[3]}" in frames[0]
        assert f"id: {seqs[4]}" in frames[1]

    asyncio.run(run_test())


def test_active_reconciliation_endpoints(auth_user):
    """GET /api/uploads/active and GET /api/import/jobs/active return active jobs."""
    token = auth_user["token"]
    user_id = auth_user["user_id"]
    headers = {"Authorization": f"Bearer {token}"}

    # Register in-memory active upload
    _active_uploads["test-upload-rec-1"] = {
        "user_id": user_id,
        "file_name": "test.mp4",
        "total_size": 10485760,
        "received_bytes": 5242880,
        "stage": "sending",
        "status": "uploading_server",
        "total_parts": 4,
        "current_part": 2,
    }

    # Insert mock source and active import job in DB
    db = SessionLocal()
    mock_src = ImportSource(
        id="src-rec-123",
        user_id=user_id,
        tg_channel_id=1234567,
        access_hash=8901234,
        title="Test Channel"
    )
    db.add(mock_src)
    db.commit()

    mock_import = ImportJob(
        id="test-import-rec-1",
        source_id="src-rec-123",
        user_id=user_id,
        status="running",
        phase="indexing",
        scanned=150,
        indexed=120,
        skipped=25,
        failed=5,
        total=500,
        bytes_indexed=52428800,
        items_per_s=15.5
    )
    db.add(mock_import)
    db.commit()
    db.close()

    try:
        # Reconcile uploads
        res_up = client.get("/api/uploads/active", headers=headers)
        assert res_up.status_code == 200
        uploads_data = res_up.json().get("uploads", [])
        assert any(u["upload_id"] == "test-upload-rec-1" for u in uploads_data)

        # Reconcile imports
        res_imp = client.get("/api/import/jobs/active", headers=headers)
        assert res_imp.status_code == 200
        import_data = res_imp.json().get("jobs", [])
        assert any(j["job_id"] == "test-import-rec-1" for j in import_data)
        matched_job = next(j for j in import_data if j["job_id"] == "test-import-rec-1")
        assert matched_job["imported"] == 120
        assert matched_job["total"] == 500
    finally:
        _active_uploads.pop("test-upload-rec-1", None)


def test_thumbnail_ready_broadcast(auth_user):
    """Verify thumbnail.ready message format contains required fields."""
    user_id = auth_user["user_id"]

    async def broadcast_thumb():
        await sse_manager.broadcast(
            user_id,
            "thumbnail.ready",
            {
                "type": "thumbnail.ready",
                "file_id": "file-xyz",
                "size": "sm",
                "sizes": ["tiny", "sm", "md"],
                "tiny_data_uri": "data:image/webp;base64,mockuri",
                "width": 1920,
                "height": 1080,
                "blurhash": "L6PZfSi_.AyE_3t7t7R**0o#DgR4"
            }
        )
        channel = sse_manager._ensure_channel(user_id)
        latest_eid, latest_etype, latest_data_str = channel._ring[-1]
        assert latest_etype == "thumbnail.ready"
        parsed = json.loads(latest_data_str)
        assert parsed["file_id"] == "file-xyz"
        assert parsed["tiny_data_uri"] == "data:image/webp;base64,mockuri"
        assert parsed["width"] == 1920

    asyncio.run(broadcast_thumb())


def test_import_job_persistence_and_resume(auth_user):
    """Verify import job DB state survives and can be resumed/paused."""
    user_id = auth_user["user_id"]
    db = SessionLocal()
    mock_src = ImportSource(
        id="src-persist-test",
        user_id=user_id,
        tg_channel_id=999999,
        access_hash=888888,
        title="Persist Channel"
    )
    db.add(mock_src)
    db.commit()

    job = ImportJob(
        id="job-persistence-test",
        source_id="src-persist-test",
        user_id=user_id,
        status="running",
        phase="indexing",
        scanned=200,
        indexed=180,
        skipped=15,
        failed=5,
        total=1000,
        bytes_indexed=104857600,
        items_per_s=25.0
    )
    db.add(job)
    db.commit()
    db.close()

    # Read from DB and transition to paused
    db = SessionLocal()
    fetched = db.query(ImportJob).filter(ImportJob.id == "job-persistence-test").first()
    assert fetched is not None
    assert fetched.scanned == 200
    fetched.status = "paused"
    db.commit()
    db.close()

    # Verify persisted paused status
    db = SessionLocal()
    refetched = db.query(ImportJob).filter(ImportJob.id == "job-persistence-test").first()
    assert refetched.status == "paused"
    db.close()
