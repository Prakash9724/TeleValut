"""
Acceptance Test Suite for Complete Web App Features:
1. Global & Subtree Search (GET /api/search)
2. Backend Favorites Persistence (POST /api/files|folders/{id}/favorite, GET /api/favorites)
3. Storage Statistics (GET /api/stats/storage)
4. Share Links & Public Access (POST/GET/DELETE /api/share, GET/POST /api/s/{token}, /download)
5. Active Sessions & Revocation (GET/DELETE /api/auth/sessions, POST /api/auth/logout)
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
from app.models.folder import Folder as FolderModel
from app.models.share_link import ShareLink
from app.models.user import User
from app.services.disk_cache import disk_cache
from app.services.session_service import clear_session_caches, create_user_session


@pytest.fixture(scope="module")
def test_env():
    temp_dir = tempfile.mkdtemp(prefix="tv_test_web_")
    db_path = os.path.join(temp_dir, "test_web.db")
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

    yield {
        "engine": engine,
        "SessionLocal": TestingSessionLocal,
        "temp_dir": temp_dir,
    }

    app.dependency_overrides.clear()
    clear_session_caches()
    database.engine = orig_engine
    database.SessionLocal = orig_session
    shutil.rmtree(temp_dir, ignore_errors=True)


@pytest.fixture
def auth_context(test_env):
    unique_num = int(time.time() * 1000) % 100000000 + int(uuid.uuid4().hex[:6], 16)
    with database.SessionLocal() as db:
        user = User(
            telegram_user_id=unique_num,
            phone_number=f"+1555{unique_num % 10000000:07d}",
            first_name="WebTester",
            username=f"web_user_{unique_num}",
            session_encrypted="mock_encrypted_session",
            storage_channel_id=123456,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        token, session = create_user_session(db, user, None, timedelta(days=7))
        db.expunge(user)

    client = TestClient(app)
    headers = {"Authorization": f"Bearer {token}", "User-Agent": "Mozilla/5.0 Chrome/120 Windows"}
    return {"user": user, "token": token, "session_id": session.id, "client": client, "headers": headers}


def test_search_global_subtree_and_filters(auth_context):
    user = auth_context["user"]
    client = auth_context["client"]
    headers = auth_context["headers"]

    root_folder_id = str(uuid.uuid4())
    sub_folder_id = str(uuid.uuid4())
    other_folder_id = str(uuid.uuid4())
    locked_folder_id = str(uuid.uuid4())

    with database.SessionLocal() as db:
        db.add_all([
            FolderModel(id=root_folder_id, user_id=user.id, name="Projects", parent_id=None),
            FolderModel(id=sub_folder_id, user_id=user.id, name="Photos 2026", parent_id=root_folder_id),
            FolderModel(id=other_folder_id, user_id=user.id, name="Invoices", parent_id=None),
            FolderModel(id=locked_folder_id, user_id=user.id, name="Secret Photos", parent_id=None, is_locked=True),
        ])
        db.add_all([
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                folder_id=sub_folder_id,
                name="vacation_sunset.jpg",
                size=2_500_000,
                mime_type="image/jpeg",
                tg_channel_id=1,
                tg_message_id=101,
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                folder_id=other_folder_id,
                name="sunset_contract.pdf",
                size=150_000,
                mime_type="application/pdf",
                tg_channel_id=1,
                tg_message_id=102,
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                folder_id=locked_folder_id,
                name="locked_sunset.jpg",
                size=500_000,
                mime_type="image/jpeg",
                tg_channel_id=1,
                tg_message_id=103,
                is_locked=True,
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                folder_id=other_folder_id,
                name="deleted_sunset.jpg",
                size=500_000,
                mime_type="image/jpeg",
                tg_channel_id=1,
                tg_message_id=104,
                deleted_at=datetime.now(timezone.utc),
            ),
        ])
        db.commit()

    # Global keyword search excludes locked and trashed items
    res = client.get("/api/search?q=sunset", headers=headers)
    assert res.status_code == 200
    data = res.json()
    names = {r["name"] for r in data["results"]}
    assert names == {"vacation_sunset.jpg", "sunset_contract.pdf"}

    # Subtree scoping from root_folder_id reaches sub_folder_id recursively
    res_sub = client.get(f"/api/search?q=sunset&folder_id={root_folder_id}", headers=headers)
    assert res_sub.status_code == 200
    sub_results = res_sub.json()["results"]
    assert len(sub_results) == 1
    assert sub_results[0]["name"] == "vacation_sunset.jpg"
    assert "Projects / Photos 2026" in sub_results[0]["folder_path"]

    # Type and size filters
    res_img = client.get("/api/search?type=images&min_size=1000000", headers=headers)
    assert res_img.status_code == 200
    assert [r["name"] for r in res_img.json()["results"]] == ["vacation_sunset.jpg"]


def test_favorites_persistence_and_listing(auth_context):
    user = auth_context["user"]
    client = auth_context["client"]
    headers = auth_context["headers"]

    file_id = str(uuid.uuid4())
    folder_id = str(uuid.uuid4())
    with database.SessionLocal() as db:
        db.add(FolderModel(id=folder_id, user_id=user.id, name="Starred Folder"))
        db.add(
            FileModel(
                id=file_id,
                user_id=user.id,
                name="important.txt",
                size=42,
                mime_type="text/plain",
                tg_channel_id=1,
                tg_message_id=201,
            )
        )
        db.commit()

    r1 = client.post(f"/api/files/{file_id}/favorite", json={"is_favorite": True}, headers=headers)
    assert r1.status_code == 200 and r1.json()["is_favorite"] is True

    r2 = client.post(f"/api/folders/{folder_id}/favorite", headers=headers)
    assert r2.status_code == 200 and r2.json()["is_favorite"] is True

    fav_res = client.get("/api/favorites", headers=headers)
    assert fav_res.status_code == 200
    fav_data = fav_res.json()
    assert fav_data["total"] == 2
    assert fav_data["files"][0]["id"] == file_id
    assert fav_data["folders"][0]["id"] == folder_id

    # Toggle off file
    r3 = client.post(f"/api/files/{file_id}/favorite", headers=headers)
    assert r3.status_code == 200 and r3.json()["is_favorite"] is False

    fav_after = client.get("/api/favorites", headers=headers).json()
    assert fav_after["total"] == 1


def test_storage_stats_endpoint(auth_context):
    user = auth_context["user"]
    client = auth_context["client"]
    headers = auth_context["headers"]

    old_date = datetime.now(timezone.utc) - timedelta(days=400)
    with database.SessionLocal() as db:
        db.add_all([
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                name="dup1.png",
                size=1_000,
                mime_type="image/png",
                sha256="abc123",
                tg_channel_id=1,
                tg_message_id=301,
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                name="dup2.png",
                size=1_000,
                mime_type="image/png",
                sha256="abc123",
                tg_channel_id=1,
                tg_message_id=302,
            ),
            FileModel(
                id=str(uuid.uuid4()),
                user_id=user.id,
                name="archive_old.zip",
                size=60 * 1024 * 1024,
                mime_type="application/zip",
                tg_channel_id=1,
                tg_message_id=303,
                created_at=old_date,
            ),
        ])
        db.commit()

    res = client.get("/api/stats/storage", headers=headers)
    assert res.status_code == 200
    stats = res.json()
    assert stats["files_count"] == 3
    assert stats["total_bytes"] == 2_000 + 60 * 1024 * 1024
    assert stats["categories"]["images"]["count"] == 2
    assert stats["categories"]["archives"]["count"] == 1
    assert len(stats["duplicates"]) == 1
    assert stats["duplicates"][0]["wasted_bytes"] == 1_000
    assert len(stats["old_items"]) == 1
    assert stats["largest_files"][0]["name"] == "archive_old.zip"


def test_share_links_password_expiry_revoke_and_download(auth_context, test_env):
    user = auth_context["user"]
    client = auth_context["client"]
    headers = auth_context["headers"]

    file_id = str(uuid.uuid4())
    locked_file_id = str(uuid.uuid4())
    content = b"Hello TeleVault Public Share!"
    with database.SessionLocal() as db:
        db.add_all([
            FileModel(
                id=file_id,
                user_id=user.id,
                name="public_doc.txt",
                size=len(content),
                mime_type="text/plain",
                tg_channel_id=1,
                tg_message_id=401,
            ),
            FileModel(
                id=locked_file_id,
                user_id=user.id,
                name="vault_secret.enc",
                size=16,
                mime_type="application/octet-stream",
                tg_channel_id=1,
                tg_message_id=402,
                is_locked=True,
            ),
        ])
        db.commit()

    # Put file bytes in disk_cache so download test needs no live Telegram network call
    cached_file = os.path.join(test_env["temp_dir"], "cached_public.txt")
    with open(cached_file, "wb") as f:
        f.write(content)
    disk_cache.index[file_id] = {"path": cached_file, "size": len(content), "last_accessed": time.time()}
    try:
        # Locked file cannot be shared
        res_locked = client.post("/api/share", json={"file_id": locked_file_id}, headers=headers)
        assert res_locked.status_code == 400

        # Create password-protected share link
        res_create = client.post(
            "/api/share",
            json={"file_id": file_id, "password": "MySecretPassword", "expires_in_days": 7, "allow_download": True},
            headers=headers,
        )
        assert res_create.status_code == 201
        share = res_create.json()
        token = share["token"]
        assert share["has_password"] is True

        # Ensure DB does not store plaintext password
        with database.SessionLocal() as db:
            row = db.query(ShareLink).filter(ShareLink.id == share["id"]).first()
            assert row.password_hash.startswith("pbkdf2_sha256$")
            assert "MySecretPassword" not in row.password_hash

        # Public GET without password -> 401
        assert client.get(f"/api/s/{token}").status_code == 401

        # Wrong password -> 401
        assert client.post(f"/api/s/{token}", json={"password": "wrong"}).status_code == 401

        # Correct password -> 200 with unlock_token
        res_unlock = client.post(f"/api/s/{token}", json={"password": "MySecretPassword"})
        assert res_unlock.status_code == 200
        unlocked = res_unlock.json()
        assert unlocked["item"]["name"] == "public_doc.txt"
        unlock_tok = unlocked["unlock_token"]

        # Public download via unlock_token works without auth
        res_dl = client.get(f"/api/s/{token}/download?unlock={unlock_tok}")
        assert res_dl.status_code == 200
        assert res_dl.content == content

        # Revoke link -> 410 Gone
        assert client.delete(f"/api/share/{share['id']}", headers=headers).status_code == 204
        assert client.get(f"/api/s/{token}").status_code == 410
    finally:
        disk_cache.index.pop(file_id, None)


def test_active_sessions_list_and_revocation(auth_context):
    user = auth_context["user"]
    client = auth_context["client"]
    headers = auth_context["headers"]

    with database.SessionLocal() as db:
        other_token, other_session = create_user_session(db, user, None, timedelta(days=7))
        other_session_id = other_session.id
        third_token, third_session = create_user_session(db, user, None, timedelta(days=7))

    # List active sessions (3 total)
    res_list = client.get("/api/auth/sessions", headers=headers)
    assert res_list.status_code == 200
    sessions = res_list.json()["sessions"]
    assert len(sessions) == 3
    current_items = [s for s in sessions if s["is_current"]]
    assert len(current_items) == 1

    # Revoke other_session explicitly -> immediately invalidates other_token
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {other_token}"}).status_code == 200
    res_rev = client.delete(f"/api/auth/sessions/{other_session_id}", headers=headers)
    assert res_rev.status_code == 204
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {other_token}"}).status_code == 401

    # Revoke all other sessions -> invalidates third_token while keeping current token valid
    res_rev_other = client.delete("/api/auth/sessions/other", headers=headers)
    assert res_rev_other.status_code == 204
    assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {third_token}"}).status_code == 401
    assert client.get("/api/auth/me", headers=headers).status_code == 200

    # Logout revokes current token
    assert client.post("/api/auth/logout", headers=headers).status_code == 204
    assert client.get("/api/auth/me", headers=headers).status_code == 401
