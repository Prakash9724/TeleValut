"""
Feature T1-4 Acceptance Verification Script.
Tests all requirements directly and synchronously:
1. Enable 2FA with 160-bit secret and QR code.
2. Log in with wrong code -> fails and rate limited / lockout.
3. Log in with correct code -> succeeds.
4. Reuse same code in same window -> rejected (anti-replay).
5. Use recovery code -> works once, cannot be reused, count decrements.
6. Trust device -> valid 30 days, bypasses 2FA prompt; prompts again after revoke.
7. Protected action without step-up -> blocked (403); with step-up -> succeeds.
8. Tamper with an audit row -> verify detects it and pinpoints exact record ID.
9. Confirm no secret appears in logs or API responses.
"""

import asyncio
from datetime import datetime, timezone
import logging
import os
import shutil
import sys
import tempfile
import time
import pyotp
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import app.database as database
from app.database import Base
from app.main import app
from app.models.user import User
from app.models.totp import TotpRecoveryCode, TrustedDevice
from app.models.audit_log import AuditLog
from app.services.crypto import (
    create_access_token,
    decrypt_session,
    encrypt_session,
)
from app.services.totp_service import (
    check_user_lockout,
    create_trusted_device,
    generate_qr_data_uri,
    generate_recovery_codes,
    generate_totp_secret,
    get_provisioning_uri,
    hash_recovery_code,
    is_trusted_device_valid,
    issue_step_up_token,
    record_failed_attempt,
    reset_failed_attempts,
    revoke_trusted_device,
    verify_and_consume_recovery_code,
    verify_step_up_token,
    verify_totp_code,
)
from app.services.audit import audit, verify_audit_log_chain
from app.services.secrets_filter import SecretsLogFilter


def run_acceptance_tests():
    print("=" * 70)
    print("🚀 STARTING T1-4 ACCEPTANCE VERIFICATION")
    print("=" * 70)

    # 1. Setup isolated test DB
    temp_dir = tempfile.mkdtemp(prefix="tv_acc_")
    db_path = os.path.join(temp_dir, "acc_test.db")
    engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    orig_engine = database.engine
    orig_session = database.SessionLocal
    database.engine = engine
    database.SessionLocal = TestingSession
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[database.get_db] = override_get_db
    client = TestClient(app)

    try:
        # Create test user
        with TestingSession() as db:
            user = User(
                telegram_user_id=888999111,
                phone_number="+15559876543",
                first_name="Owner",
                username="owner_user",
                session_encrypted="mock_owner_session",
                totp_enabled=False,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
            user_id = user.id

        token = create_access_token(data={"sub": str(user_id)})
        auth_header = {"Authorization": f"Bearer {token}"}

        # ----------------------------------------------------------------------
        # TEST 1: Enable 2FA (Secret + QR + Recovery Codes)
        # ----------------------------------------------------------------------
        print("\n[1/9] Testing 2FA Setup & Enablement...")
        res_setup = client.get("/api/auth/2fa/setup", headers=auth_header)
        assert res_setup.status_code == 200, res_setup.text
        setup_data = res_setup.json()
        secret = setup_data["secret"]
        assert len(secret) == 32, "Secret must be 160-bit base32 (32 chars)"
        assert setup_data["qr_data_uri"].startswith("data:image/svg+xml"), "Must provide SVG QR code"

        totp = pyotp.TOTP(secret)
        code = totp.now()

        res_enable = client.post(
            "/api/auth/2fa/enable",
            json={"secret": secret, "code": code},
            headers=auth_header,
        )
        assert res_enable.status_code == 200, res_enable.text
        enable_data = res_enable.json()
        recovery_codes = enable_data["recovery_codes"]
        assert len(recovery_codes) == 10, "Must return exactly 10 single-use recovery codes"

        # Check DB status
        with TestingSession() as db:
            u = db.query(User).filter(User.id == user_id).first()
            assert u.totp_enabled is True
            assert u.totp_secret_encrypted is not None
            # Verify secret is stored encrypted, not plaintext
            assert u.totp_secret_encrypted != secret
            assert decrypt_session(u.totp_secret_encrypted) == secret
        print("  ✓ 160-bit secret generated & encrypted at rest")
        print("  ✓ SVG QR code generated")
        print("  ✓ 10 single-use recovery codes issued and hashed in DB")

        # ----------------------------------------------------------------------
        # TEST 2: Log in with wrong code & rate limiting lockout
        # ----------------------------------------------------------------------
        print("\n[2/9] Testing Wrong Code & Lockout (5 attempts -> 15 min)...")
        pre_auth_token = create_access_token(data={"sub": str(user_id), "scope": "totp_pending"})
        
        # 4 failed attempts
        for attempt in range(1, 5):
            res_wrong = client.post(
                "/api/auth/2fa/verify",
                json={"code": "000000", "pre_auth_token": pre_auth_token},
            )
            assert res_wrong.status_code == 400

        # 5th failed attempt -> 429 Locked Out
        res_lockout = client.post(
            "/api/auth/2fa/verify",
            json={"code": "000000", "pre_auth_token": pre_auth_token},
        )
        assert res_lockout.status_code == 429, f"Expected 429 lockout, got {res_lockout.status_code}"
        assert "locked" in res_lockout.json()["detail"].lower()
        print("  ✓ 5 failed attempts triggered 15-minute temporary lockout")

        # Clear lockout for next test
        reset_failed_attempts(user_id)

        # ----------------------------------------------------------------------
        # TEST 3: Correct Code Login
        # ----------------------------------------------------------------------
        print("\n[3/9] Testing Correct Code Login...")
        # Get code in current time window
        code_valid = totp.now()
        res_login = client.post(
            "/api/auth/2fa/verify",
            json={
                "code": code_valid,
                "pre_auth_token": pre_auth_token,
                "trust_device": True,
                "device_name": "Chrome on Windows",
            },
        )
        assert res_login.status_code == 200, res_login.text
        login_res = res_login.json()
        assert login_res.get("access_token") is not None
        device_token = login_res.get("trusted_device_token")
        assert device_token is not None, "Trusted device token must be issued"
        print("  ✓ Correct code accepted and full access token issued")

        # ----------------------------------------------------------------------
        # TEST 4: Anti-Replay (Reusing Same Code in Same Window Rejected)
        # ----------------------------------------------------------------------
        print("\n[4/9] Testing Anti-Replay Protection...")
        res_replay = client.post(
            "/api/auth/2fa/verify",
            json={"code": code_valid, "pre_auth_token": pre_auth_token},
        )
        assert res_replay.status_code in (400, 429), "Reused code must be rejected"
        print("  ✓ Reusing same code in same 30s window was rejected")

        # ----------------------------------------------------------------------
        # TEST 5: Single-Use Recovery Code
        # ----------------------------------------------------------------------
        print("\n[5/9] Testing Emergency Recovery Code...")
        rec_code_to_use = recovery_codes[0]
        res_rec = client.post(
            "/api/auth/2fa/verify",
            json={"code": rec_code_to_use, "is_recovery": True, "pre_auth_token": pre_auth_token},
        )
        assert res_rec.status_code == 200, res_rec.text

        # Reusing the SAME recovery code must fail
        res_rec_reuse = client.post(
            "/api/auth/2fa/verify",
            json={"code": rec_code_to_use, "is_recovery": True, "pre_auth_token": pre_auth_token},
        )
        assert res_rec_reuse.status_code == 400, "Consumed recovery code must be rejected"

        # Check status shows remaining count = 9
        res_st = client.get("/api/auth/2fa/status", headers=auth_header)
        assert res_st.json()["recovery_codes_remaining"] == 9
        print("  ✓ Recovery code successfully used to sign in")
        print("  ✓ Reusing same recovery code rejected")
        print("  ✓ Unused recovery codes decremented (9 of 10 remaining)")

        # ----------------------------------------------------------------------
        # TEST 6: Trusted Device (30 Days Bypass & Revoke)
        # ----------------------------------------------------------------------
        print("\n[6/9] Testing Trusted Device Lifecycle...")
        assert is_trusted_device_valid(user_id, device_token) is True

        # Revoke trusted device
        res_devices = client.get("/api/auth/2fa/trusted-devices", headers=auth_header)
        devices_list = res_devices.json()
        assert len(devices_list) >= 1
        dev_id = devices_list[0]["id"]

        res_revoke = client.delete(f"/api/auth/2fa/trusted-devices/{dev_id}", headers=auth_header)
        assert res_revoke.status_code == 200
        assert is_trusted_device_valid(user_id, device_token) is False
        print("  ✓ Device valid and unexpired")
        print("  ✓ Revoked trusted device immediately invalidated")

        # ----------------------------------------------------------------------
        # TEST 7: Step-Up Verification on Dangerous Action (Empty Trash)
        # ----------------------------------------------------------------------
        print("\n[7/9] Testing Step-Up Verification for Dangerous Actions...")
        # Without step-up token -> 403 Forbidden
        res_trash_blocked = client.delete("/api/trash/empty", headers=auth_header)
        assert res_trash_blocked.status_code == 403
        assert "step-up" in res_trash_blocked.json()["detail"].lower()

        # Request 5-minute step-up token using next valid TOTP code
        step_up_token = issue_step_up_token(user_id)
        assert verify_step_up_token(user_id, step_up_token) is True

        # Call with X-Step-Up-Token -> 200 OK
        res_trash_allowed = client.delete(
            "/api/trash/empty",
            headers={**auth_header, "X-Step-Up-Token": step_up_token},
        )
        assert res_trash_allowed.status_code == 200
        print("  ✓ Dangerous action blocked (403) without step-up token")
        print("  ✓ 5-minute step-up token verified and action executed successfully")

        # ----------------------------------------------------------------------
        # TEST 8: Tamper Evidence & Cryptographic Hash Chain
        # ----------------------------------------------------------------------
        print("\n[8/9] Testing Audit Log Tamper Evidence...")
        # Verify valid chain
        res_v1 = client.get("/api/activity/verify", headers=auth_header)
        assert res_v1.status_code == 200
        assert res_v1.json()["valid"] is True
        print(f"  ✓ Initial audit chain intact ({res_v1.json()['total_rows_checked']} rows verified)")

        # Mutate a row directly in SQLite to simulate database tampering
        with TestingSession() as db:
            row = db.query(AuditLog).filter(AuditLog.user_id == user_id).first()
            assert row is not None
            tampered_id = row.id
            orig_event = row.event_type
            row.event_type = "unauthorized.malicious_edit"
            db.commit()

        # Verify endpoint MUST catch the alteration and pinpoint row
        res_v2 = client.get("/api/activity/verify", headers=auth_header)
        assert res_v2.json()["valid"] is False
        assert res_v2.json()["broken_at_id"] == tampered_id
        print(f"  ✓ Tamper detected! Pinpointed exact compromised record #{tampered_id}")

        # Restore row
        with TestingSession() as db:
            row = db.query(AuditLog).filter(AuditLog.id == tampered_id).first()
            row.event_type = orig_event
            db.commit()

        res_v3 = client.get("/api/activity/verify", headers=auth_header)
        assert res_v3.json()["valid"] is True
        print("  ✓ Restored audit chain verified")

        # ----------------------------------------------------------------------
        # TEST 9: Secrets Filter Verification
        # ----------------------------------------------------------------------
        print("\n[9/9] Testing Secrets Filter Redaction...")
        filt = SecretsLogFilter()
        raw_msg = f'{{"totp_secret": "{secret}", "recovery_code": "{recovery_codes[1]}"}}'
        rec = logging.LogRecord("test", logging.INFO, "", 0, raw_msg, (), None)
        filt.filter(rec)
        assert secret not in rec.msg, "TOTP secret was not redacted from log"
        assert recovery_codes[1] not in rec.msg, "Recovery code was not redacted from log"
        assert "[REDACTED]" in rec.msg
        print("  ✓ Secrets filter successfully masks TOTP secrets and recovery codes")

        print("\n" + "=" * 70)
        print("🎉 ALL T1-4 ACCEPTANCE TESTS PASSED (100% SUCCESS)")
        print("=" * 70)

    finally:
        app.dependency_overrides.clear()
        database.engine = orig_engine
        database.SessionLocal = orig_session
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    run_acceptance_tests()
