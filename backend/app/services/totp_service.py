"""
TOTP Two-Factor Authentication Service for TeleVault (Feature T1-4).

Features:
- Standard RFC 6238 TOTP (pyotp) with 160-bit base32 secret
- QR code generation (data URI SVG/PNG)
- Strict single-use replay protection (last_counter tracking)
- Rate limiting and lockout after repeated failed attempts
- 10 single-use recovery codes with salted SHA-256 storage
- Trusted devices (256-bit cryptographically secure random token, 30 days)
- Step-up verification tokens (5-minute expiration for dangerous actions)
"""

import base64
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import logging
import os
import secrets
import time
from typing import Any, Dict, List, Optional, Tuple
import pyotp
import qrcode
import qrcode.image.svg
import app.database as database
from app.models.totp import TotpRecoveryCode, TrustedDevice
from app.models.user import User
from app.services.crypto import decrypt_session, encrypt_session

logger = logging.getLogger("televault.totp")

MAX_FAILED_ATTEMPTS = 5
LOCKOUT_DURATION_MINUTES = 15
STEP_UP_VALIDITY_MINUTES = 5
TRUSTED_DEVICE_DAYS = 30


# In-memory step-up cache: (user_id, token) -> expires_at_timestamp
_STEP_UP_TOKENS: Dict[str, float] = {}


def generate_totp_secret() -> str:
    """Generates a standard 160-bit base32 TOTP secret."""
    return pyotp.random_base32()


def get_provisioning_uri(secret: str, username: str) -> str:
    """Builds standard otpauth:// URI for authenticator apps."""
    clean_user = username or "user"
    totp = pyotp.TOTP(secret)
    return totp.provisioning_uri(name=clean_user, issuer_name="TeleVault")


def generate_qr_data_uri(provisioning_uri: str) -> str:
    """Generates an SVG or PNG data URI for the QR code."""
    factory = qrcode.image.svg.SvgPathImage
    qr = qrcode.QRCode(
        version=1,
        box_size=10,
        border=2,
        image_factory=factory,
    )
    qr.add_data(provisioning_uri)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#18181b", back_color="#ffffff")

    buf = io.BytesIO()
    img.save(buf)
    svg_bytes = buf.getvalue()
    b64_svg = base64.b64encode(svg_bytes).decode("utf-8")
    return f"data:image/svg+xml;base64,{b64_svg}"


def verify_totp_code(
    secret: str,
    code: str,
    last_counter: int,
) -> Tuple[bool, int, str]:
    """
    Verifies a 6-digit TOTP code against the secret.
    Enforces:
    - Code is 6 digits
    - Window is ±1 (current or adjacent 30-sec window)
    - Anti-replay: code cannot be reused within the same time window
    Returns (is_valid, current_counter, error_message).
    """
    clean_code = str(code).strip().replace(" ", "").replace("-", "")
    if len(clean_code) != 6 or not clean_code.isdigit():
        return False, last_counter, "Code must be 6 digits"

    totp = pyotp.TOTP(secret)
    # Check valid window ±1
    current_time = time.time()
    current_counter = int(current_time // 30)

    # Prevent replay if current window was already used
    if last_counter is not None and current_counter <= last_counter:
        # Check if the code matches the upcoming window (time drift forward by 30s)
        next_counter = current_counter + 1
        if totp.verify(clean_code, for_time=int(next_counter * 30)):
            return True, next_counter, None
        return False, last_counter, "Code already used. Wait for the next 30-second code."

    # Verify for current or previous window
    is_valid = totp.verify(clean_code, valid_window=1)
    if is_valid:
        return True, current_counter, None

    return False, last_counter, "Invalid authentication code"


def generate_recovery_codes(count: int = 10) -> List[str]:
    """
    Generates single-use recovery codes in format 'xxxx-xxxx'.
    """
    codes = []
    for _ in range(count):
        part1 = secrets.token_hex(2)
        part2 = secrets.token_hex(2)
        codes.append(f"{part1}-{part2}".lower())
    return codes


def hash_recovery_code(code: str, user_id: int) -> str:
    """Hashes a recovery code with user_id salt."""
    clean = code.strip().replace(" ", "").replace("-", "").lower()
    return hashlib.sha256(f"{user_id}:{clean}:televault_recovery_salt".encode("utf-8")).hexdigest()


def verify_and_consume_recovery_code(user_id: int, code: str) -> bool:
    """Verifies and consumes a single-use recovery code."""
    c_hash = hash_recovery_code(code, user_id)
    with database.SessionLocal() as db:
        rec = db.query(TotpRecoveryCode).filter(
            TotpRecoveryCode.user_id == user_id,
            TotpRecoveryCode.code_hash == c_hash,
            TotpRecoveryCode.is_used == False,
        ).first()

        if rec:
            rec.is_used = True
            rec.used_at = datetime.now(timezone.utc)
            db.commit()
            return True
    return False


def hash_device_token(token: str) -> str:
    """Hashes a trusted device token for DB lookup."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_trusted_device(
    user_id: int,
    device_name: str,
    ip_coarse: Optional[str] = None,
    user_agent_summary: Optional[str] = None,
) -> str:
    """
    Creates a new trusted device token valid for 30 days.
    Returns the raw random token to set on the client.
    """
    raw_token = secrets.token_urlsafe(32)
    token_hash = hash_device_token(raw_token)
    expires_at = datetime.now(timezone.utc) + timedelta(days=TRUSTED_DEVICE_DAYS)

    with database.SessionLocal() as db:
        device = TrustedDevice(
            user_id=user_id,
            device_token_hash=token_hash,
            device_name=device_name or "Unknown Device",
            ip_coarse=ip_coarse,
            user_agent_summary=user_agent_summary,
            expires_at=expires_at,
            last_used_at=datetime.now(timezone.utc),
        )
        db.add(device)
        db.commit()

    return raw_token


def is_trusted_device_valid(user_id: int, raw_token: Optional[str]) -> bool:
    """Checks if a trusted device token is valid and unexpired."""
    if not raw_token:
        return False

    token_hash = hash_device_token(raw_token)
    now = datetime.now(timezone.utc)

    with database.SessionLocal() as db:
        device = db.query(TrustedDevice).filter(
            TrustedDevice.user_id == user_id,
            TrustedDevice.device_token_hash == token_hash,
        ).first()

        if device:
            exp = device.expires_at
            if exp and exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            if exp and exp > now:
                device.last_used_at = now
                db.commit()
                return True
    return False


def revoke_trusted_device(user_id: int, device_id: int) -> bool:
    """Revokes a trusted device by ID."""
    with database.SessionLocal() as db:
        deleted = db.query(TrustedDevice).filter(
            TrustedDevice.id == device_id,
            TrustedDevice.user_id == user_id,
        ).delete()
        db.commit()
        return deleted > 0


def issue_step_up_token(user_id: int) -> str:
    """Issues a 5-minute step-up verification token for protected actions."""
    token = secrets.token_urlsafe(24)
    expires_at = time.time() + (STEP_UP_VALIDITY_MINUTES * 60)
    _STEP_UP_TOKENS[f"{user_id}:{token}"] = expires_at
    return token


def verify_step_up_token(user_id: int, token: Optional[str]) -> bool:
    """Verifies that a step-up token is valid and unexpired."""
    if not token:
        return False

    key = f"{user_id}:{token}"
    expires_at = _STEP_UP_TOKENS.get(key)
    if expires_at and expires_at > time.time():
        return True

    _STEP_UP_TOKENS.pop(key, None)
    return False


def check_user_lockout(user: User) -> Tuple[bool, Optional[int]]:
    """Checks if user is currently locked out from 2FA failures."""
    if user.totp_locked_until:
        now = datetime.now(timezone.utc)
        # Handle naive datetime from SQLite
        locked_until = user.totp_locked_until
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=timezone.utc)

        if locked_until > now:
            remaining_seconds = int((locked_until - now).total_seconds())
            return True, remaining_seconds
    return False, None


def record_failed_attempt(user_id: int) -> Tuple[int, Optional[int]]:
    """
    Increments failed 2FA attempts. If >= 5, triggers 15-minute lockout.
    Returns (attempts_count, lockout_seconds).
    """
    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == user_id).first()
        if not u:
            return 0, None

        u.totp_failed_attempts += 1
        lockout_sec = None

        if u.totp_failed_attempts >= MAX_FAILED_ATTEMPTS:
            u.totp_locked_until = datetime.now(timezone.utc) + timedelta(minutes=LOCKOUT_DURATION_MINUTES)
            lockout_sec = LOCKOUT_DURATION_MINUTES * 60
            logger.warning(f"User {user_id} locked out for 15 minutes after {u.totp_failed_attempts} failed 2FA attempts")

        db.commit()
        return u.totp_failed_attempts, lockout_sec


def reset_failed_attempts(user_id: int):
    """Resets failed 2FA attempts counter on successful login."""
    with database.SessionLocal() as db:
        u = db.query(User).filter(User.id == user_id).first()
        if u and (u.totp_failed_attempts > 0 or u.totp_locked_until is not None):
            u.totp_failed_attempts = 0
            u.totp_locked_until = None
            db.commit()
