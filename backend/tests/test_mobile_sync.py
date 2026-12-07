"""
Acceptance Test Suite for Phase 2 Mobile Devices & Auto-Backup Sync API:
1. Device registration & upsert (POST /api/devices/register)
2. Listing companion devices (GET /api/devices)
3. Updating sync state & pending count (PATCH /api/devices/{id})
4. Batch SHA-256 deduplication check (POST /api/sync/check) excluding locked/trashed files
5. Device disconnection (DELETE /api/devices/{id})
"""

from datetime import datetime, timedelta, timezone
import os
import shutil
import sys
import tempfile
import time
import uuid
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app.database as database
from app.database import Base
from app.main import app
from app.models.file import File as FileModel
from app.models.user import User
from app.services.session_service import clear_session_caches, create_user_session


@pytest.fixture(scope="module")
def mobile_env():
    temp_dir = tempfile.mkdtemp(prefix="tv_test_mobile_")
    db_path = os.path.join(temp_dir, "test_mobile.db")
    engine = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    with engine.connect() as conn:
        conn.execute(text("PRAGMA journal_mode=WAL;"))
        conn.commit()

    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    orig_engine = database.engine
    orig_session = database.SessionLocal
    database.engine = engine
    database.SessionLocal = TestingSessionLocal

    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[database.get_db] = override_get_db
    clear_session_caches()

    yield {"SessionLocal": TestingSessionLocal}

    app.dependency_overrides.clear()
    clear_session_caches()
    database.engine = orig_engine
    database.SessionLocal = orig_session
    shutil.rmtree(temp_dir, ignore_errors=True)


@pytest.fixture
def mobile_auth(mobile_env):
    unique_num = int(time.time() * 1000) % 100000000 + int(uuid.uuid4().hex[:6], 16)
    with database.SessionLocal() as db:
        user = User(
            telegram_user_id=unique_num,
            phone_number=f"+1555{unique_num % 10000000:07d}",
            first_name="AndroidTester",
            username=f"android_user_{unique_num}",
            session_encrypted="mock_encrypted_session",
            storage_channel_id=654321,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        token, _ = create_user_session(db, user, None, timedelta(days=7))
        db.expunge(user)

    client = TestClient(app)
    headers = {"Authorization": f"Bearer {token}", "User-Agent": "okhttp/4.12.0"}
    return {"user": user, "client": client, "headers": headers}


def test_mobile_device_lifecycle_and_sync_check(mobile_auth):
    user = mobile_auth["user"]
    client = mobile_auth["client"]
    headers = mobile_auth["headers"]

    # Seed user's Drive with one normal photo, one trashed photo, and one locked file
    normal_sha = "a" * 64
    trashed_sha = "b" * 64
    locked_sha = "c" * 64
    new_photo_sha = "d" * 64

    with database.SessionLocal() as db:
        db.add_all([
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                name="IMG_20261204_001.jpg",
                size=3_200_000,
                mime_type="image/jpeg",
                sha256=normal_sha,
                tg_channel_id=1,
                tg_message_id=901,
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                name="IMG_TRASHED.jpg",
                size=1_100_000,
                mime_type="image/jpeg",
                sha256=trashed_sha,
                tg_channel_id=1,
                tg_message_id=902,
                deleted_at=datetime.now(timezone.utc),
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                name="VAULT_SECRET.bin",
                size=900_000,
                mime_type="application/octet-stream",
                sha256=locked_sha,
                tg_channel_id=1,
                tg_message_id=903,
                is_locked=True,
            ),
        ])
        db.commit()

    # 1. Register Android device
    dev_uuid = f"android-{uuid.uuid4()}"
    res_reg = client.post(
        "/api/devices/register",
        json={
            "device_id": dev_uuid,
            "device_name": "Google Pixel 8 Pro",
            "model": "Pixel 8 Pro",
            "platform": "android",
            "app_version": "1.0.0",
            "auto_backup_enabled": True,
            "pending_sync_count": 3,
        },
        headers=headers,
    )
    assert res_reg.status_code == 201
    dev = res_reg.json()
    assert dev["name"] == "Google Pixel 8 Pro"
    assert dev["pending_sync_count"] == 3
    row_id = dev["id"]

    # Re-registering same device_id updates existing row instead of duplicating
    res_upsert = client.post(
        "/api/devices/register",
        json={
            "device_id": dev_uuid,
            "device_name": "Pixel 8 Pro Updated",
            "pending_sync_count": 2,
        },
        headers=headers,
    )
    assert res_upsert.status_code == 201
    assert res_upsert.json()["id"] == row_id

    # 2. Batch sync hash deduplication check (case-insensitive)
    res_sync = client.post(
        "/api/sync/check",
        json={
            "hashes": [normal_sha.upper(), trashed_sha, locked_sha, new_photo_sha],
            "device_id": dev_uuid,
            "pending_count": 1,
        },
        headers=headers,
    )
    assert res_sync.status_code == 200
    sync_data = res_sync.json()
    assert sync_data["existing_hashes"] == [normal_sha]
    assert set(sync_data["missing_hashes"]) == {trashed_sha, locked_sha, new_photo_sha}
    assert sync_data["total_checked"] == 4

    # 3. Verify GET /api/devices reflects updated last_sync_at and pending_sync_count
    res_list = client.get("/api/devices", headers=headers)
    assert res_list.status_code == 200
    devices = res_list.json()["devices"]
    assert len(devices) == 1
    assert devices[0]["name"] == "Pixel 8 Pro Updated"
    assert devices[0]["last_sync_at"] is not None
    assert devices[0]["pending_sync_count"] == 1

    # 4. Update via PATCH /api/devices/{id}
    res_patch = client.patch(
        f"/api/devices/{row_id}",
        json={"pending_sync_count": 0, "mark_synced": True, "auto_backup_enabled": False},
        headers=headers,
    )
    assert res_patch.status_code == 200
    assert res_patch.json()["pending_sync_count"] == 0
    assert res_patch.json()["auto_backup_enabled"] is False

    # 5. Verify /api/photos route works for Android PhotosScreen
    res_photos = client.get("/api/photos?limit=90", headers=headers)
    assert res_photos.status_code == 200
    assert "files" in res_photos.json()

    # 6. Disconnect device
    res_del = client.delete(f"/api/devices/{row_id}", headers=headers)
    assert res_del.status_code == 204
    assert client.get("/api/devices", headers=headers).json()["devices"] == []
