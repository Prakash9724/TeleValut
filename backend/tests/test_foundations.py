import asyncio
import logging
import os
import sys
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal
from app.models.user import User
from app.models.job import Job
from app.models.audit_log import AuditLog
from app.services.secrets_filter import SecretsLogFilter, setup_secrets_log_filter
from app.services.audit import audit
from app.services.job_runner import job_runner, PRIORITY_USER_ACTION, PRIORITY_MAINTENANCE


def test_secrets_log_filter():
    logger = logging.getLogger("televault.test")

    # Verify session strings
    raw_session = "1BZb81938102938109238109283109283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283019283"
    sanitized = SecretsLogFilter.sanitize(f"User session is {raw_session}")
    assert "[REDACTED_TELEGRAM_SESSION]" in sanitized
    assert raw_session not in sanitized

    # Verify Bearer token
    raw_token = "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.doNotLeakThisTokenString"
    sanitized_token = SecretsLogFilter.sanitize(f"Authorization: {raw_token}")
    assert "Bearer [REDACTED_JWT]" in sanitized_token
    assert "doNotLeakThisTokenString" not in sanitized_token

    # Verify passwords/passphrases
    sanitized_json = SecretsLogFilter.sanitize('{"passphrase": "mySecretPassword123"}')
    assert '"passphrase": "[REDACTED]"' in sanitized_json
    assert "mySecretPassword123" not in sanitized_json


def test_audit_helper():
    async def _run():
        print("[TEST] Step 1: Getting user...", flush=True)
        with SessionLocal() as db:
            user = db.query(User).first()
            if not user:
                user = User(
                    telegram_user_id=9999991,
                    phone_number="+919999999991",
                    first_name="AuditTester",
                    session_encrypted="fake_encrypted_session",
                )
                db.add(user)
                db.commit()
                db.refresh(user)
            user_id = user.id
        print(f"[TEST] Step 2: User id={user_id}. Calling audit...", flush=True)

        # Call audit
        log_entry = await audit(
            event_type="auth.login",
            target_type="user",
            target_id=str(user_id),
            details={"ip": "127.0.0.1", "method": "otp"},
            user_id=user_id,
            ip_address="127.0.0.1",
        )
        print("[TEST] Step 3: audit returned!", flush=True)
        assert log_entry is not None
        assert log_entry.id is not None
        assert log_entry.event_type == "auth.login"
        assert "otp" in log_entry.details_json

        # Verify in DB
        print("[TEST] Step 4: verifying in DB...", flush=True)
        with SessionLocal() as db:
            stored = db.query(AuditLog).filter(AuditLog.id == log_entry.id).first()
            assert stored is not None
            assert stored.user_id == user_id
            assert stored.target_id == str(user_id)
        print("[TEST] Step 5: Finished!", flush=True)

    asyncio.run(_run())


def test_job_runner_execution():
    async def _run():
        executed_jobs = []

        async def mock_handler(job_id, payload, progress_cb):
            await progress_cb(50, 100)
            await asyncio.sleep(0.02)
            await progress_cb(100, 100)
            executed_jobs.append(job_id)
            return {"processed": payload.get("count", 0)}

        job_runner.register_handler("test.mock_job", mock_handler)
        await job_runner.start()

        with SessionLocal() as db:
            user = db.query(User).first()
            user_id = user.id if user else 1

        job_id = await job_runner.enqueue_job(
            user_id=user_id,
            job_type="test.mock_job",
            payload={"count": 42},
            priority=PRIORITY_USER_ACTION,
        )

        # Wait for completion
        for _ in range(30):
            await asyncio.sleep(0.05)
            with SessionLocal() as db:
                j = db.query(Job).filter(Job.id == job_id).first()
                if j and j.status == "completed":
                    break

        with SessionLocal() as db:
            j = db.query(Job).filter(Job.id == job_id).first()
            assert j is not None
            assert j.status == "completed"
            assert j.progress == 100
            assert "42" in (j.result_json or "")

        await job_runner.stop()

    asyncio.run(_run())


if __name__ == "__main__":
    test_secrets_log_filter()
    print("test_secrets_log_filter PASSED")
    test_audit_helper()
    print("test_audit_helper PASSED")
    test_job_runner_execution()
    print("test_job_runner_execution PASSED")
    print("ALL TESTS PASSED!")
