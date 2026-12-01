"""
Comprehensive hardening tests for SecretsLogFilter.

Verifies:
1. Telethon StringSession pattern across multiple DCs (DC1-DC5: 1AZb, 1BZb, 1CZb, 1DZb, 1EZb)
   and arbitrary base64 sessions ~240-400 chars.
2. Query strings (?code=..., &phone_code_hash=..., &token=..., &passphrase=...).
3. Request bodies in JSON and Form encoded strings.
4. Exception tracebacks (record.exc_info and record.exc_text).
5. Uvicorn access logs and error log records.
"""

import io
import logging
import re
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.secrets_filter import SecretsLogFilter, setup_secrets_log_filter


def test_telethon_string_sessions_across_dcs():
    # DC1 through DC5 typical prefixes in Telethon 1.x
    dcs = ["1AZb", "1BZb", "1CZb", "1DZb", "1EZb"]
    for dc_prefix in dcs:
        # Generate 350-character mock session string
        session = dc_prefix + "A" * 340 + "=="
        raw = f"Connected client with session={session} successfully"
        sanitized = SecretsLogFilter.sanitize(raw)
        assert "[REDACTED_TELEGRAM_SESSION]" in sanitized, f"Failed for {dc_prefix}"
        assert session not in sanitized, f"Session leaked for {dc_prefix}"

    # Also test URL-safe base64 characters (- and _)
    url_safe_session = "1BZb" + "abc_DEF-123" * 28 + "="
    raw2 = f"Exported session: {url_safe_session}"
    sanitized2 = SecretsLogFilter.sanitize(raw2)
    assert "[REDACTED_TELEGRAM_SESSION]" in sanitized2
    assert url_safe_session not in sanitized2


def test_query_string_redaction():
    urls = [
        "GET /api/auth/verify?code=12345&phone_code_hash=abc123xyz HTTP/1.1",
        "POST /api/vault/unlock?vault_passphrase=SuperSecretPassphrase!&token=jwt_xyz",
        "GET /download?file_id=123&access_token=secret_token_val&api_hash=hash9988",
    ]
    for url in urls:
        sanitized = SecretsLogFilter.sanitize(url)
        assert "12345" not in sanitized
        assert "abc123xyz" not in sanitized
        assert "SuperSecretPassphrase!" not in sanitized
        assert "secret_token_val" not in sanitized
        assert "hash9988" not in sanitized
        assert "[REDACTED]" in sanitized


def test_json_and_form_body_redaction():
    json_payload = '{"phone": "+123456789", "phone_code_hash": "sec_hash_9988", "code": "654321", "password": "UserPass123!"}'
    sanitized_json = SecretsLogFilter.sanitize(json_payload)
    assert "sec_hash_9988" not in sanitized_json
    assert "654321" not in sanitized_json
    assert "UserPass123!" not in sanitized_json
    assert '"code": "[REDACTED]"' in sanitized_json
    assert '"password": "[REDACTED]"' in sanitized_json

    form_payload = "grant_type=password&username=alice&password=SuperSecretPassword99&code=112233"
    sanitized_form = SecretsLogFilter.sanitize(form_payload)
    assert "SuperSecretPassword99" not in sanitized_form
    assert "112233" not in sanitized_form
    assert "password=[REDACTED]" in sanitized_form


def test_exception_traceback_sanitization():
    log_stream = io.StringIO()
    handler = logging.StreamHandler(log_stream)
    handler.setFormatter(logging.Formatter("%(levelname)s: %(message)s\n%(exc_text)s"))

    logger = logging.getLogger("televault.test.exc")
    logger.setLevel(logging.DEBUG)
    logger.handlers = [handler]
    logger.addFilter(SecretsLogFilter())

    fake_session = "1BZb" + "X" * 300
    try:
        # Raise an exception containing the secret in local variables or error message
        raise ValueError(f"Failed to authenticate session {fake_session} with code 887766")
    except Exception:
        logger.exception("An unhandled error occurred during login")

    output = log_stream.getvalue()
    assert fake_session not in output, "Session leaked in exception traceback!"
    assert "[REDACTED_TELEGRAM_SESSION]" in output
    print("[PASS] Exception traceback sanitized successfully.")


def test_uvicorn_access_log_record():
    log_stream = io.StringIO()
    handler = logging.StreamHandler(log_stream)
    handler.setFormatter(logging.Formatter("%(message)s"))

    uvicorn_logger = logging.getLogger("uvicorn.access")
    uvicorn_logger.setLevel(logging.INFO)
    uvicorn_logger.handlers = [handler]
    uvicorn_logger.addFilter(SecretsLogFilter())

    # Simulate uvicorn access record args
    # '%s - "%s %s HTTP/%s" %d'
    client_addr = "127.0.0.1:50000"
    method = "GET"
    full_path = "/api/auth/telegram/callback?phone_code_hash=abcdef7788&code=998877"
    http_version = "1.1"
    status_code = 200

    uvicorn_logger.info(
        '%s - "%s %s HTTP/%s" %d',
        client_addr,
        method,
        full_path,
        http_version,
        status_code,
    )

    output = log_stream.getvalue()
    assert "abcdef7788" not in output
    assert "998877" not in output
    assert "[REDACTED]" in output
    print("[PASS] Uvicorn access log sanitized successfully.")


if __name__ == "__main__":
    test_telethon_string_sessions_across_dcs()
    print("[PASS] Telethon string sessions across DCs test passed.")
    test_query_string_redaction()
    print("[PASS] Query string redaction test passed.")
    test_json_and_form_body_redaction()
    print("[PASS] JSON and form body redaction test passed.")
    test_exception_traceback_sanitization()
    test_uvicorn_access_log_record()
    print("\nALL SECRETS FILTER HARDENING TESTS PASSED!")
