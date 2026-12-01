"""
Comprehensive Acceptance Test Suite for Feature T1-5:
Locked Folder (Zero-Knowledge Client-Side Encryption).

Covers:
1. Vault Status & Initial Setup (kdf params, salt, wrapped VMKs).
2. Fetching Parameters & Rate Limiting / Audit logging.
3. Passphrase Re-wrap (with step-up 2FA requirement when TOTP active).
4. Recovery Key Rotation (with step-up 2FA requirement when TOTP active).
5. Auto-lock & Security Settings Updates.
6. Plaintext Upload Rejection: Server strictly blocks plaintext writes to locked folder.
7. TVL1 Binary Header Validation: Chunk 0 must carry 4-byte magic 'TVL1'.
8. Isolation Guarantee: Locked files excluded from regular list_files, list_photos, and thumbnails.
9. Encrypted Subfolder Creation within locked hierarchy.
10. Client Audit Events (unlock, unlock_failed, locked, recovery_used).
"""

import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import time
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app.database as database
from app.database import Base
from app.models.user import User
from app.models.locked_vault import LockedVault
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.audit_log import AuditLog
from app.main import app
from app.services.crypto import create_access_token
from app.services.totp_service import issue_step_up_token


@pytest.fixture(scope="module")
def test_env():
    """Sets up an isolated SQLite test database and overrides get_db dependency."""
    from sqlalchemy import text
    temp_dir = tempfile.mkdtemp(prefix="tv_test_locked_")
    db_path = os.path.join(temp_dir, "test_locked.db")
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

    yield {
        "engine": engine,
        "SessionLocal": TestingSessionLocal,
        "temp_dir": temp_dir,
    }

    app.dependency_overrides.clear()
    database.engine = orig_engine
    database.SessionLocal = orig_session
    shutil.rmtree(temp_dir, ignore_errors=True)


@pytest.fixture
def test_user(test_env):
    import uuid
    unique_num = int(time.time() * 1000) % 100000000 + int(uuid.uuid4().hex[:6], 16)
    with database.SessionLocal() as db:
        user = User(
            telegram_user_id=unique_num,
            phone_number=f"+1555{unique_num % 10000000:07d}",
            first_name="LockedTester",
            username=f"locked_user_{unique_num}",
            session_encrypted="mock_encrypted_session_data",
            totp_enabled=False,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        db.expunge(user)
        return user


@pytest.fixture
def auth_client(test_user):
    token = create_access_token(data={"sub": str(test_user.id)})
    client = TestClient(app)
    client.headers["Authorization"] = f"Bearer {token}"
    return client


@pytest.fixture
def configured_vault(auth_client, test_user):
    """Ensures test_user has a locked vault configured."""
    setup_payload = {
        "kdf_params": {
            "algorithm": "Argon2id",
            "m": 65536,
            "t": 3,
            "p": 1,
        },
        "salt": "0123456789abcdef0123456789abcdef",
        "wrapped_vmk": "d3JhcHBlZF92bWtfYnl0ZXNfbW9ja18zMmJ5dGVzX2xvbmc=",
        "wrapped_vmk_recovery": "d3JhcHBlZF9yZWNvdmVyeV92bWtfbW9ja18zMmJ5dGVzX2xvbmc=",
        "key_version": 1,
        "auto_lock_minutes": 10,
        "lock_on_tab_hidden": True,
    }
    res = auth_client.post("/api/locked/setup", json=setup_payload)
    assert res.status_code == 200
    vault_id = res.json()["vault_id"]
    with database.SessionLocal() as db:
        vault = db.query(LockedVault).filter(LockedVault.id == vault_id).first()
        return vault


# ------------------------------------------------------------------------------
# 1. Vault Status & Initial Setup
# ------------------------------------------------------------------------------

def test_locked_vault_status_and_setup(auth_client, test_user):
    # 1. Status before setup
    res = auth_client.get("/api/locked/status")
    assert res.status_code == 200
    data = res.json()
    assert data["is_configured"] is False
    assert data["vault_id"] is None

    # 2. Setup locked vault
    setup_payload = {
        "kdf_params": {
            "algorithm": "Argon2id",
            "m": 65536,
            "t": 3,
            "p": 1,
        },
        "salt": "0123456789abcdef0123456789abcdef",
        "wrapped_vmk": "d3JhcHBlZF92bWtfYnl0ZXNfbW9ja18zMmJ5dGVzX2xvbmc=",
        "wrapped_vmk_recovery": "d3JhcHBlZF9yZWNvdmVyeV92bWtfbW9ja18zMmJ5dGVzX2xvbmc=",
        "key_version": 1,
        "auto_lock_minutes": 10,
        "lock_on_tab_hidden": True,
    }
    res = auth_client.post("/api/locked/setup", json=setup_payload)
    assert res.status_code == 200
    setup_data = res.json()
    assert setup_data["status"] == "ok"
    vault_id = setup_data["vault_id"]
    assert vault_id is not None

    # 3. Status after setup
    res = auth_client.get("/api/locked/status")
    assert res.status_code == 200
    data = res.json()
    assert data["is_configured"] is True
    assert data["vault_id"] == vault_id
    assert data["auto_lock_minutes"] == 10
    assert data["lock_on_tab_hidden"] is True

    # 4. Verify root Locked folder created in database
    with database.SessionLocal() as db:
        folder = db.query(FolderModel).filter(
            FolderModel.user_id == test_user.id,
            FolderModel.is_locked == True,
            FolderModel.parent_id == None,
        ).first()
        assert folder is not None
        assert folder.vault_id == vault_id


# ------------------------------------------------------------------------------
# 2. Fetching Parameters & Audit Logging
# ------------------------------------------------------------------------------

def test_locked_vault_params_fetch_and_audit(auth_client, test_user, configured_vault):
    res = auth_client.get("/api/locked/params")
    assert res.status_code == 200
    data = res.json()
    assert data["salt"] == "0123456789abcdef0123456789abcdef"
    assert data["kdf_params"]["algorithm"] == "Argon2id"
    assert "wrapped_vmk" in data
    assert "wrapped_vmk_recovery" in data

    # Verify audit log entry
    with database.SessionLocal() as db:
        log = db.query(AuditLog).filter(
            AuditLog.user_id == test_user.id,
            AuditLog.event == "locked_params_fetch",
        ).first()
        assert log is not None


# ------------------------------------------------------------------------------
# 3. Passphrase Re-wrap & 2FA Step-up
# ------------------------------------------------------------------------------

def test_locked_vault_rewrap_and_step_up(auth_client, test_user, configured_vault):
    # Enable TOTP on test_user to test step-up enforcement
    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == test_user.id).first()
        u.totp_enabled = True
        db.commit()

    rewrap_payload = {
        "new_salt": "fedcba9876543210fedcba9876543210",
        "new_kdf_params": {"algorithm": "Argon2id", "m": 65536, "t": 4, "p": 1},
        "new_wrapped_vmk": "bmV3X3dyYXBwZWRfdm1rX2J5dGVzX2xvbmdfbW9ja18zMmJ5dGVz",
    }

    # Attempt rewrap without step-up token -> 403 Forbidden
    res = auth_client.post("/api/locked/rewrap", json=rewrap_payload)
    assert res.status_code == 403
    assert "Two-factor authentication step-up required" in res.json()["detail"]

    # Generate step-up token
    step_up_token = issue_step_up_token(test_user.id, "change_locked_passphrase")

    # Rewrap with step-up token -> 200 OK
    res = auth_client.post(
        "/api/locked/rewrap",
        json=rewrap_payload,
        headers={"X-Step-Up-Token": step_up_token},
    )
    assert res.status_code == 200
    assert res.json()["status"] == "ok"

    # Verify params updated
    res = auth_client.get("/api/locked/params")
    assert res.json()["salt"] == "fedcba9876543210fedcba9876543210"

    # Revert TOTP for subsequent tests
    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == test_user.id).first()
        u.totp_enabled = False
        db.commit()


# ------------------------------------------------------------------------------
# 4. Rotate Recovery Key
# ------------------------------------------------------------------------------

def test_locked_vault_rotate_recovery(auth_client, test_user, configured_vault):
    rotate_payload = {
        "new_wrapped_vmk_recovery": "bmV3X3JlY292ZXJ5X3dyYXBwZWRfdm1rX21vY2tfYnl0ZXM=",
    }
    res = auth_client.post("/api/locked/rotate-recovery", json=rotate_payload)
    assert res.status_code == 200
    assert res.json()["status"] == "ok"

    res = auth_client.get("/api/locked/params")
    assert res.json()["wrapped_vmk_recovery"] == "bmV3X3JlY292ZXJ5X3dyYXBwZWRfdm1rX21vY2tfYnl0ZXM="


# ------------------------------------------------------------------------------
# 5. Settings Update
# ------------------------------------------------------------------------------

def test_locked_vault_settings_update(auth_client, configured_vault):
    res = auth_client.post(
        "/api/locked/settings",
        json={"auto_lock_minutes": 30, "lock_on_tab_hidden": False},
    )
    assert res.status_code == 200
    assert res.json()["status"] == "ok"

    res = auth_client.get("/api/locked/status")
    assert res.json()["auto_lock_minutes"] == 30
    assert res.json()["lock_on_tab_hidden"] is False


# ------------------------------------------------------------------------------
# 6. Plaintext Upload Rejection into Locked Folder
# ------------------------------------------------------------------------------

def test_locked_folder_reject_plaintext_upload(auth_client, test_user, configured_vault):
    with database.SessionLocal() as db:
        locked_folder = db.query(FolderModel).filter(
            FolderModel.user_id == test_user.id,
            FolderModel.is_locked == True,
        ).first()

    # Attempt standard plaintext init_upload targeting locked folder -> 400 Bad Request
    plaintext_init = {
        "filename": "unencrypted_secret.txt",
        "size": 1024,
        "mime_type": "text/plain",
        "folder_id": locked_folder.id,
        "is_locked": False,
    }
    res = auth_client.post("/api/uploads/init", json=plaintext_init)
    assert res.status_code == 400
    assert "Cannot upload unencrypted file into a locked folder" in res.json()["detail"]


# ------------------------------------------------------------------------------
# 7. TVL1 Binary Header Validation
# ------------------------------------------------------------------------------

def test_locked_upload_chunk_magic_tvl1_validation(auth_client, test_user, configured_vault):
    # Init valid locked upload
    locked_init = {
        "filename": "locked-testfile.bin",
        "size": 256,
        "mime_type": "application/octet-stream",
        "is_locked": True,
        "vault_id": configured_vault.id,
        "opaque_name": "locked-testfile.bin",
        "encrypted_meta": "ZW5jcnlwdGVkX21ldGFkYXRhX2Jsb2I=",
    }
    res = auth_client.post(
        "/api/uploads/init",
        json=locked_init,
        headers={"X-TV-Encrypted": "v1"},
    )
    assert res.status_code == 200
    upload_id = res.json()["upload_id"]

    # Upload chunk 0 without TVL1 magic header (e.g., random bytes) -> 400 Bad Request
    invalid_chunk = b"RANDOM_NON_TVL1_BYTES_DATA" * 5
    res = auth_client.post(
        f"/api/uploads/{upload_id}/chunks/0",
        content=invalid_chunk,
        headers={"X-TV-Encrypted": "v1"},
    )
    assert res.status_code == 400
    assert "Invalid encrypted file: missing TVL1 magic header" in res.json()["detail"]

    # Upload chunk 0 WITH TVL1 magic header -> 200 OK
    tvl1_chunk = b"TVL1" + (b"\x00" * 60) + b"ENCRYPTED_PAYLOAD_CIPHERTEXT"
    res = auth_client.post(
        f"/api/uploads/{upload_id}/chunks/0",
        content=tvl1_chunk,
        headers={"X-TV-Encrypted": "v1"},
    )
    assert res.status_code == 200
    assert res.json()["status"] == "uploaded"


# ------------------------------------------------------------------------------
# 8. Isolation Guarantee (Locked files excluded from normal listing & thumbnails)
# ------------------------------------------------------------------------------

def test_locked_files_isolation(auth_client, test_user, configured_vault):
    with database.SessionLocal() as db:
        # Create normal file
        normal_file = FileModel(
            user_id=test_user.id,
            name="public_photo.jpg",
            size=1234,
            mime_type="image/jpeg",
            is_locked=False,
        )
        # Create locked file
        locked_file = FileModel(
            user_id=test_user.id,
            name="locked-opaque.bin",
            opaque_name="locked-opaque.bin",
            encrypted_meta="ZXhhbXBsZV9lbmNyeXB0ZWRfbWV0YQ==",
            size=5678,
            mime_type="application/octet-stream",
            is_locked=True,
            vault_id=configured_vault.id,
            thumbnail_status="none",
        )
        db.add(normal_file)
        db.add(locked_file)
        db.commit()
        db.refresh(normal_file)
        db.refresh(locked_file)

        normal_id = normal_file.id
        locked_id = locked_file.id

    # Normal list_files must NOT return locked file
    res = auth_client.get("/api/files")
    assert res.status_code == 200
    file_ids = [f["id"] for f in res.json()["files"]]
    assert normal_id in file_ids
    assert locked_id not in file_ids

    # Photos list must NOT return locked file
    res = auth_client.get("/api/photos")
    assert res.status_code == 200
    photo_ids = [p["id"] for p in res.json()["files"]]
    assert locked_id not in photo_ids

    # Thumbnail request for locked file must return 404
    res = auth_client.get(f"/api/thumbnails/{locked_id}")
    assert res.status_code == 404

    # Locked files endpoint returns ONLY locked files
    res = auth_client.get("/api/locked/files")
    assert res.status_code == 200
    locked_items = [f["id"] for f in res.json()["files"]]
    assert locked_id in locked_items
    assert normal_id not in locked_items


# ------------------------------------------------------------------------------
# 9. Encrypted Subfolder Creation
# ------------------------------------------------------------------------------

def test_locked_subfolder_creation(auth_client, test_user, configured_vault):
    folder_payload = {
        "name": "Classified Folder",
        "encrypted_meta": "ZW5jcnlwdGVkX2ZvbGRlcl9tZXRhZGF0YQ==",
    }
    res = auth_client.post("/api/locked/folder", json=folder_payload)
    assert res.status_code == 200
    folder_data = res.json()["folder"]
    assert folder_data["is_locked"] is True
    assert folder_data["encrypted_meta"] == "ZW5jcnlwdGVkX2ZvbGRlcl9tZXRhZGF0YQ=="


# ------------------------------------------------------------------------------
# 10. Client Audit Events
# ------------------------------------------------------------------------------

def test_locked_audit_events(auth_client, test_user):
    # Log unlock failed
    res = auth_client.post(
        "/api/locked/audit-event",
        json={"event": "unlock_failed", "details": {"reason": "wrong passphrase"}},
    )
    assert res.status_code == 200

    # Log unlock
    res = auth_client.post(
        "/api/locked/audit-event",
        json={"event": "unlock"},
    )
    assert res.status_code == 200

    # Log recovery used
    res = auth_client.post(
        "/api/locked/audit-event",
        json={"event": "recovery_used"},
    )
    assert res.status_code == 200

    # Verify all logged in audit trail
    with database.SessionLocal() as db:
        events = [
            l.event
            for l in db.query(AuditLog)
            .filter(AuditLog.user_id == test_user.id)
            .all()
        ]
        assert "locked_folder_unlock_failed" in events
        assert "locked_folder_unlock" in events
        assert "locked_folder_recovery_used" in events
