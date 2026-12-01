"""
SecretsLogFilter for TeleVault.

Intercepts and redacts sensitive credentials:
- Telethon StringSessions: generic pattern (starts with "1", length ~350 base64 chars across all DCs)
- JWT Bearer tokens
- Query string parameters (code, phone_code_hash, token, passphrase, password)
- Request body JSON and form values for credentials
- Exception tracebacks and formatted exc_text
- Uvicorn access and error logs
"""

import logging
import re
from typing import Any

# Regex patterns matching secret representations
SECRET_PATTERNS = [
    # Telethon StringSession: starts with "1", 200-420 chars of base64/URL-safe base64
    (
        re.compile(r"\b1[0-9A-Za-z_\-+/]{200,420}={0,2}\b"),
        "[REDACTED_TELEGRAM_SESSION]",
    ),
    # JWT Bearer tokens
    (
        re.compile(r"Bearer\s+[A-Za-z0-9_\-\.]+", re.IGNORECASE),
        "Bearer [REDACTED_JWT]",
    ),
    # Query string parameters: ?code=... &phone_code_hash=... &token=...
    (
        re.compile(
            r"(?<=[?&])((?:code|phone_code_hash|password|passphrase|token|session|secret|totp_secret|recovery_code|device_token|access_token|vault_passphrase|api_hash)=)([^&\s\"'>]+)",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    # Passphrases, passwords, tokens, hashes in JSON bodies
    (
        re.compile(
            r'("(?:password|passphrase|secret|totp_secret|recovery_code|recovery_codes|device_token|token|api_hash|session_encrypted|phone_code_hash|vault_passphrase|code|access_token)"\s*:\s*)"[^"]+"',
            re.IGNORECASE,
        ),
        r'\1"[REDACTED]"',
    ),
    # Passphrases, passwords, tokens in Form / Key-Value strings
    (
        re.compile(
            r"((?:password|passphrase|secret|totp_secret|recovery_code|device_token|token|api_hash|session_encrypted|phone_code_hash|vault_passphrase|code)=)[^\s,&\"']+",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]",
    ),
    # Labeled encryption keys (32 or 64 hex chars)
    (
        re.compile(
            r'("(?:key|aes_key|vault_key|auth_key|secret_key|salt)"\s*:\s*)"[a-fA-F0-9]{32,64}"',
            re.IGNORECASE,
        ),
        r'\1"[REDACTED_KEY]"',
    ),
]


class SecretsLogFilter(logging.Filter):
    """
    Log filter that intercepts and masks sensitive secrets
    from all log records (messages, args, and exception tracebacks).
    """

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            # 1. Sanitize main message
            if hasattr(record, "msg") and isinstance(record.msg, str):
                record.msg = self.sanitize(record.msg)

            # 2. Sanitize args (tuple or dict)
            if record.args:
                if isinstance(record.args, dict):
                    record.args = {
                        k: self.sanitize(v) if isinstance(v, str) else v
                        for k, v in record.args.items()
                    }
                elif isinstance(record.args, (list, tuple)):
                    record.args = tuple(
                        self.sanitize(v) if isinstance(v, str) else v
                        for v in record.args
                    )

            # 3. Sanitize exception traceback if formatted or present
            if record.exc_info and not record.exc_text:
                record.exc_text = logging.Formatter().formatException(record.exc_info)
            if record.exc_text and isinstance(record.exc_text, str):
                record.exc_text = self.sanitize(record.exc_text)

        except Exception:
            pass
        return True

    @classmethod
    def sanitize(cls, text: str) -> str:
        if not text or not isinstance(text, str):
            return text
        for pattern, replacement in SECRET_PATTERNS:
            text = pattern.sub(replacement, text)
        return text


def setup_secrets_log_filter():
    """Installs SecretsLogFilter onto all application and server loggers."""
    filter_instance = SecretsLogFilter()

    # Loggers to protect
    logger_names = [
        None,  # Root logger
        "televault",
        "televault.audit",
        "televault.timing",
        "televault.uploads",
        "televault.caption_metadata",
        "televault.vault_checkpoint",
        "televault.rebuild_engine",
        "uvicorn",
        "uvicorn.access",
        "uvicorn.error",
        "fastapi",
    ]

    for name in logger_names:
        l = logging.getLogger(name)
        # Avoid duplicate filters
        if not any(isinstance(f, SecretsLogFilter) for f in l.filters):
            l.addFilter(filter_instance)
        for h in l.handlers:
            if not any(isinstance(f, SecretsLogFilter) for f in h.filters):
                h.addFilter(filter_instance)
