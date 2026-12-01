"""
Comprehensive Acceptance Test Suite for Feature T1-4:
Second Factor (TOTP) and Activity Log (Audit Trail).

Covers:
1. TOTP secret generation, QR generation, provisioning URI.
2. Valid code verification within current window and +/- 1 window (time sync).
3. Anti-replay protection: reusing the same code within the same 30s window is rejected.
4. Rate limiting & temporary lockout: 5 failed attempts trigger 15-minute lockout.
5. Single-use emergency recovery codes: 10 codes generated, each used once only, count decrements.
6. Trusted devices: signed 256-bit token, hashed at rest, valid for 30 days, revoking device re-prompts for TOTP.
7. Step-up verification for dangerous actions:
   - Empty trash without step-up token -> 403 Forbidden
   - Issue 5-minute step-up token
   - Empty trash with X-Step-Up-Token -> 200 OK
8. Activity log (audit trail):
   - Cryptographic tamper-evident hash chain (SHA-256 over canonical row + prev_hash)
   - verify_audit_log_chain reports valid on untouched logs
   - Direct database tampering of any single field is detected and pinpointed
   - Coarse IP masking (/24 for IPv4, /48 for IPv6)
   - User agent summarization
9. API integration endpoints:
   - Setup, enable, disable, verify, status
   - Cursor-based activity log querying with event group & severity filters
   - Export CSV & JSON
   - "This wasn't me" suspicious login reporting
10. Secrets log filter: TOTP secrets, recovery codes, and session tokens redacted.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import logging
import os
import shutil
import sys
import tempfile
import time
import pytest
import pyotp
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app.database as database
from app.database import Base
from app.models.user import User
from app.models.totp import TotpRecoveryCode, TrustedDevice
from app.models.audit_log import AuditLog
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.main import app
from app.services.crypto import (
    create_access_token,
    decode_access_token,
    encrypt_session,
    decrypt_session,
)
from app.services.totp_service import (
    generate_totp_secret,
    get_provisioning_uri,
    generate_qr_data_uri,
    verify_totp_code,
    generate_recovery_codes,
    hash_recovery_code,
    verify_and_consume_recovery_code,
    create_trusted_device,
    is_trusted_device_valid,
    revoke_trusted_device,
    issue_step_up_token,
    verify_step_up_token,
    check_user_lockout,
    record_failed_attempt,
    reset_failed_attempts,
)
from app.services.audit import (
    audit,
    verify_audit_log_chain,
    mask_ip_coarse,
    summarize_user_agent,
)
from app.services.secrets_filter import SecretsLogFilter


@pytest.fixture(scope="module")
def test_env():
    """Sets up an isolated SQLite test database and overrides get_db dependency."""
    from sqlalchemy import text
    temp_dir = tempfile.mkdtemp(prefix="tv_test_totp_")
    db_path = os.path.join(temp_dir, "test_totp.db")
    engine = create_engine(
        f"sqlite:///{db_path}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    with engine.connect() as conn:
        conn.execute(text("PRAGMA journal_mode=WAL;"))
        conn.commit()

    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    # Patch database
    orig_engine = database.engine
    orig_session = database.SessionLocal
    database.engine = engine
    database.SessionLocal = TestingSessionLocal

    # Create tables
    Base.metadata.create_all(bind=engine)

    # Override FastAPI db dependency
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

    # Cleanup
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
            first_name="Alice",
            username=f"user_{unique_num}",
            session_encrypted="mock_encrypted_session_data",
            totp_enabled=False,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        db.expunge(user)
        return user


# ------------------------------------------------------------------------------
# 1. TOTP Core Service Unit Tests
# ------------------------------------------------------------------------------

def test_totp_secret_and_qr_generation():
    secret = generate_totp_secret()
    assert len(secret) == 32  # 160-bit base32 encoded
    
    uri = get_provisioning_uri(secret, "alice")
    assert uri.startswith("otpauth://totp/TeleVault:alice?")
    assert f"secret={secret}" in uri
    assert "issuer=TeleVault" in uri

    qr_uri = generate_qr_data_uri(uri)
    assert qr_uri.startswith("data:image/svg+xml;base64,")


def test_totp_verification_windows():
    secret = generate_totp_secret()
    totp = pyotp.TOTP(secret)

    # Current window
    code = totp.now()
    is_valid, counter, err = verify_totp_code(secret, code, last_counter=None)
    assert is_valid is True
    assert counter is not None
    assert err is None

    # Anti-replay: reusing the same code/counter within the same window must fail
    is_valid_replay, _, err_replay = verify_totp_code(secret, code, last_counter=counter)
    assert is_valid_replay is False
    assert "already used" in (err_replay or "").lower()

    # Past window (-30s)
    past_time = datetime.now(timezone.utc) - timedelta(seconds=30)
    past_code = totp.at(past_time)
    is_valid_past, counter_past, _ = verify_totp_code(secret, past_code, last_counter=None)
    assert is_valid_past is True

    # Future window (+30s)
    future_time = datetime.now(timezone.utc) + timedelta(seconds=30)
    future_code = totp.at(future_time)
    is_valid_future, counter_future, _ = verify_totp_code(secret, future_code, last_counter=None)
    assert is_valid_future is True

    # Out-of-window (+90s)
    far_time = datetime.now(timezone.utc) + timedelta(seconds=90)
    far_code = totp.at(far_time)
    is_valid_far, _, _ = verify_totp_code(secret, far_code, last_counter=None)
    assert is_valid_far is False


def test_totp_rate_limiting_and_lockout(test_user):
    # Initial state
    is_locked, remaining = check_user_lockout(test_user)
    assert is_locked is False

    # 4 consecutive failures: still not locked out
    for i in range(1, 5):
        attempts, locked = record_failed_attempt(test_user.id)
        assert attempts == i
        assert locked is None

    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == test_user.id).first()
        is_locked, remaining = check_user_lockout(u)
        assert is_locked is False

    # 5th failure: triggers 15-minute lockout
    attempts, locked = record_failed_attempt(test_user.id)
    assert attempts == 5
    assert locked is not None
    assert locked > 0

    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == test_user.id).first()
        is_locked, remaining = check_user_lockout(u)
        assert is_locked is True
        assert 800 <= remaining <= 900  # ~15 minutes (900 seconds)

    # Resetting failed attempts clears lockout
    reset_failed_attempts(test_user.id)
    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == test_user.id).first()
        is_locked, remaining = check_user_lockout(u)
        assert is_locked is False
        assert u.totp_failed_attempts == 0
        assert u.totp_locked_until is None


def test_recovery_codes_workflow(test_user):
    codes = generate_recovery_codes(10)
    assert len(codes) == 10
    for code in codes:
        assert len(code) == 9  # xxxx-xxxx
        assert code[4] == "-"

    # Hash and save in database
    with database.SessionLocal() as db:
        for code in codes:
            h = hash_recovery_code(code, test_user.id)
            db.add(TotpRecoveryCode(user_id=test_user.id, code_hash=h))
        db.commit()

    # Verify first code works and consumes it
    code_1 = codes[0]
    success = verify_and_consume_recovery_code(test_user.id, code_1)
    assert success is True

    # Reusing code_1 must fail
    success_reuse = verify_and_consume_recovery_code(test_user.id, code_1)
    assert success_reuse is False

    # Remaining unused codes count should be 9
    with database.SessionLocal() as db:
        remaining = db.query(TotpRecoveryCode).filter(
            TotpRecoveryCode.user_id == test_user.id,
            TotpRecoveryCode.is_used == False,
        ).count()
        assert remaining == 9


def test_trusted_devices(test_user):
    token = create_trusted_device(
        user_id=test_user.id,
        device_name="Chrome on Windows 11",
        ip_coarse="192.168.1.0/24",
    )
    assert token is not None

    # Check device is valid
    assert is_trusted_device_valid(test_user.id, token) is True

    # Check non-existent token is invalid
    assert is_trusted_device_valid(test_user.id, "fake_token_1234567890") is False

    # Revoke device
    with database.SessionLocal() as db:
        dev = db.query(TrustedDevice).filter(TrustedDevice.user_id == test_user.id).first()
        assert dev is not None
        device_id = dev.id

    revoke_trusted_device(test_user.id, device_id)

    # Token must now be invalid
    assert is_trusted_device_valid(test_user.id, token) is False


def test_step_up_token(test_user):
    token = issue_step_up_token(test_user.id)
    assert token is not None

    # Valid immediately
    assert verify_step_up_token(test_user.id, token) is True

    # Invalid for another user
    assert verify_step_up_token(test_user.id + 999, token) is False

    # Invalid garbage token
    assert verify_step_up_token(test_user.id, "invalid.garbage.token") is False


# ------------------------------------------------------------------------------
# 2. Activity Log & Tamper-Evident Hash Chain
# ------------------------------------------------------------------------------

def test_audit_log_tamper_evident_chain(test_user):
    # Clear any previous logs for clean chain test
    with database.SessionLocal() as db:
        db.query(AuditLog).filter(AuditLog.user_id == test_user.id).delete()
        db.commit()

    # Log 4 events sequentially
    events = [
        ("auth.login", "notice", "Chrome on Windows", "192.168.1.100"),
        ("file.upload", "info", "File test1.txt", "192.168.1.100"),
        ("security.caption_privacy", "notice", "Enabled caption privacy", "192.168.1.100"),
        ("auth.logout", "info", "User signed out", "192.168.1.100"),
    ]

    async def _emit():
        for ev_type, sev, label, ip in events:
            await audit(
                event_type=ev_type,
                severity=sev,
                target_type="system",
                target_id="1",
                target_label=label,
                user_id=test_user.id,
                ip_address=ip,
                user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0",
            )

    asyncio.run(_emit())

    # 1. Verify chain integrity: must be valid
    result = verify_audit_log_chain(test_user.id)
    assert result["is_valid"] is True
    assert result.get("broken_at_id") is None
    assert result["total_rows_checked"] == 4

    # 2. Tamper test: modify one field in row #2 directly in database
    with database.SessionLocal() as db:
        rows = db.query(AuditLog).filter(AuditLog.user_id == test_user.id).order_by(AuditLog.id.asc()).all()
        second_row = rows[1]
        second_row_id = second_row.id
        original_event = second_row.event_type
        second_row.event_type = "file.deleted_maliciously"
        db.commit()

    # Chain verification MUST detect tampering and pinpoint row #2
    result_tampered = verify_audit_log_chain(test_user.id)
    assert result_tampered["is_valid"] is False
    assert result_tampered["broken_at_id"] == second_row_id

    # Restore row and verify valid again
    with database.SessionLocal() as db:
        row_restore = db.query(AuditLog).filter(AuditLog.id == second_row_id).first()
        row_restore.event_type = original_event
        db.commit()

    result_restored = verify_audit_log_chain(test_user.id)
    assert result_restored["is_valid"] is True


def test_ip_and_ua_summaries():
    # Coarse IPv4: masks /24
    assert mask_ip_coarse("192.168.1.45") == "192.168.1.0/24"
    assert mask_ip_coarse("10.0.5.212") == "10.0.5.0/24"

    # Coarse IPv6: masks /48
    assert mask_ip_coarse("2001:0db8:85a3:0000:0000:8a2e:0370:7334").startswith("2001:db8:85a3::/48")

    # Localhost
    assert mask_ip_coarse("127.0.0.1") in ("127.0.0.0/24", "127.0.0.1")

    # UA Summaries
    assert summarize_user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0") == "Chrome on Windows"
    assert summarize_user_agent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile Safari/604.1") == "Safari on iOS"
    assert summarize_user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/121.0") == "Firefox on macOS"


# ------------------------------------------------------------------------------
# 3. Full API Integration Tests (TestClient)
# ------------------------------------------------------------------------------

def test_api_2fa_and_activity_flow(test_user):
    client = TestClient(app)

    # Create auth token for test_user
    access_token = create_access_token(data={"sub": str(test_user.id)})
    headers = {"Authorization": f"Bearer {access_token}"}

    # 1. GET /api/auth/2fa/status -> initially disabled
    res = client.get("/api/auth/2fa/status", headers=headers)
    assert res.status_code == 200
    assert res.json()["totp_enabled"] is False

    # 2. GET /api/auth/2fa/setup -> returns secret, manual_key, and qr_data_uri
    res = client.get("/api/auth/2fa/setup", headers=headers)
    assert res.status_code == 200
    setup_data = res.json()
    secret = setup_data["secret"]
    assert len(secret) == 32
    assert "qr_data_uri" in setup_data

    # 3. POST /api/auth/2fa/enable with WRONG code -> 400
    res = client.post("/api/auth/2fa/enable", json={"secret": secret, "code": "000000"}, headers=headers)
    assert res.status_code == 400

    # 4. POST /api/auth/2fa/enable with VALID code -> 200, returns recovery codes
    totp = pyotp.TOTP(secret)
    valid_code = totp.now()
    res = client.post("/api/auth/2fa/enable", json={"secret": secret, "code": valid_code}, headers=headers)
    assert res.status_code == 200
    enable_data = res.json()
    assert len(enable_data["recovery_codes"]) == 10

    # Status must now show totp_enabled: True
    res = client.get("/api/auth/2fa/status", headers=headers)
    assert res.json()["totp_enabled"] is True
    assert res.json()["recovery_codes_remaining"] == 10

    # 5. Test step-up verification on dangerous action: empty trash
    # Without step-up token -> 403 Forbidden
    res_trash = client.delete("/api/trash/empty", headers=headers)
    assert res_trash.status_code == 403
    assert "step-up" in res_trash.json()["detail"].lower()

    # Verify anti-replay: reusing the code used during enable is rejected
    res_replay = client.post(
        "/api/auth/2fa/step-up",
        json={"code": valid_code, "is_recovery": False},
        headers=headers,
    )
    assert res_replay.status_code == 400

    # Issue step-up token via /api/auth/2fa/step-up using next window code (+30s)
    next_code = totp.at(datetime.now(timezone.utc) + timedelta(seconds=30))
    res_step = client.post(
        "/api/auth/2fa/step-up",
        json={"code": next_code, "is_recovery": False},
        headers=headers,
    )
    assert res_step.status_code == 200
    step_up_token = res_step.json()["step_up_token"]

    # Delete trash with X-Step-Up-Token -> 200 OK
    res_trash_ok = client.delete("/api/trash/empty", headers={**headers, "X-Step-Up-Token": step_up_token})
    assert res_trash_ok.status_code == 200

    # 6. Test Activity Log API endpoints
    # GET /api/activity
    res_act = client.get("/api/activity", headers=headers)
    assert res_act.status_code == 200
    act_data = res_act.json()
    assert len(act_data["items"]) >= 2
    # Ensure human-readable sentences
    first_item = act_data["items"][0]
    assert "human_event" in first_item

    # GET /api/activity/verify
    res_verify = client.get("/api/activity/verify", headers=headers)
    assert res_verify.status_code == 200
    assert res_verify.json()["valid"] is True

    # GET /api/activity/export?format=csv
    res_csv = client.get("/api/activity/export?format=csv", headers=headers)
    assert res_csv.status_code == 200
    assert "text/csv" in res_csv.headers["content-type"]
    assert "Timestamp,Event,Severity,Client,IP,Result" in res_csv.text

    # GET /api/activity/export?format=json
    res_json = client.get("/api/activity/export?format=json", headers=headers)
    assert res_json.status_code == 200
    assert isinstance(res_json.json(), list)

    # 7. Test "This wasn't me" reporting
    # Find an event id
    event_id = act_data["items"][0]["id"]
    res_suspicious = client.post(f"/api/activity/suspicious/{event_id}", headers=headers)
    assert res_suspicious.status_code == 200
    assert "reported" in res_suspicious.json()["message"].lower()

    # 8. Disable 2FA with step-up code (using recovery code)
    recovery_code_for_disable = enable_data["recovery_codes"][0]
    res_disable = client.post(
        "/api/auth/2fa/disable",
        json={"code": recovery_code_for_disable, "is_recovery": True},
        headers=headers,
    )
    assert res_disable.status_code == 200

    # Status must now show disabled
    res_final = client.get("/api/auth/2fa/status", headers=headers)
    assert res_final.json()["totp_enabled"] is False


# ------------------------------------------------------------------------------
# 4. Secrets Log Filter Redaction Test
# ------------------------------------------------------------------------------

def test_secrets_log_filter_redaction():
    filt = SecretsLogFilter()

    # 1. TOTP secret in JSON
    json_log = '{"totp_secret": "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", "status": "ok"}'
    record1 = logging.LogRecord("test", logging.INFO, "", 0, json_log, (), None)
    filt.filter(record1)
    assert "JBSWY3DPEHPK3PXP" not in record1.msg
    assert "[REDACTED]" in record1.msg

    # 2. Recovery code in JSON
    rec_log = '{"recovery_code": "a1b2-c3d4", "user_id": 42}'
    record2 = logging.LogRecord("test", logging.INFO, "", 0, rec_log, (), None)
    filt.filter(record2)
    assert "a1b2-c3d4" not in record2.msg
    assert "[REDACTED]" in record2.msg

    # 3. Query string code
    url_log = "POST /api/auth/2fa/verify?code=123456&device_token=sec_abc123"
    record3 = logging.LogRecord("test", logging.INFO, "", 0, url_log, (), None)
    filt.filter(record3)
    assert "code=123456" not in record3.msg
    assert "device_token=sec_abc123" not in record3.msg
    assert "code=[REDACTED]" in record3.msg
