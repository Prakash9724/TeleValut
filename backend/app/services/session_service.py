"""
Active User Session management and JWT jti revocation service.
"""

from datetime import datetime, timedelta, timezone
import time
from typing import Dict, Iterable, Optional, Tuple
import uuid
from fastapi import Request
from sqlalchemy.orm import Session
from app.models.user import User
from app.models.user_session import UserSession
from app.services.audit import mask_ip_coarse, summarize_user_agent
from app.services.crypto import create_access_token

# jti -> (cache_expiry_ts, is_revoked)
_revoked_jti_cache: Dict[str, Tuple[float, bool]] = {}

# jti -> last time last_active_at was flushed to DB
_last_active_flush: Dict[str, float] = {}


def mark_jti_revoked(jti: Optional[str]) -> None:
    """Immediately caches a jti as revoked."""
    if not jti:
        return
    _revoked_jti_cache[jti] = (time.time() + 300.0, True)


def mark_jtis_revoked(jtis: Iterable[Optional[str]]) -> None:
    """Immediately caches multiple jtis as revoked."""
    for jti in jtis:
        mark_jti_revoked(jti)


def clear_session_caches() -> None:
    """Clears in-memory session caches (useful in tests)."""
    _revoked_jti_cache.clear()
    _last_active_flush.clear()


def _extract_client_info(request: Optional[Request]) -> Tuple[Optional[str], Optional[str], str]:
    if not request:
        return None, None, "Unknown Client"
    forwarded_for = request.headers.get("x-forwarded-for")
    raw_ip = forwarded_for.split(",")[0].strip() if forwarded_for else (request.client.host if request.client else None)
    raw_ua = request.headers.get("user-agent", "")
    ip_coarse = mask_ip_coarse(raw_ip)
    device_name = summarize_user_agent(raw_ua)
    return ip_coarse, (raw_ua[:500] if raw_ua else None), device_name


def create_user_session(
    db: Session,
    user: User,
    request: Optional[Request],
    expires_delta: timedelta,
) -> Tuple[str, UserSession]:
    """Creates a UserSession DB record and returns (jwt_token, session_row)."""
    jti = uuid.uuid4().hex
    now = datetime.now(timezone.utc)
    expires_at = now + expires_delta
    ip_coarse, raw_ua, device_name = _extract_client_info(request)

    session_row = UserSession(
        id=uuid.uuid4().hex,
        user_id=user.id,
        token_jti=jti,
        device_name=device_name,
        ip_coarse=ip_coarse,
        user_agent=raw_ua,
        created_at=now,
        last_active_at=now,
        expires_at=expires_at,
    )
    db.add(session_row)
    db.commit()
    db.refresh(session_row)

    _revoked_jti_cache[jti] = (time.time() + 10.0, False)
    _last_active_flush[jti] = time.time()

    token = create_access_token(
        data={"sub": str(user.id), "tg_id": user.telegram_user_id, "jti": jti},
        expires_delta=expires_delta,
    )
    return token, session_row


def refresh_or_create_session(
    db: Session,
    user: User,
    current_jti: Optional[str],
    request: Optional[Request],
    expires_delta: timedelta,
) -> str:
    """Extends an existing active UserSession or creates one if legacy token lacks jti."""
    now = datetime.now(timezone.utc)
    if current_jti:
        row = (
            db.query(UserSession)
            .filter(
                UserSession.user_id == user.id,
                UserSession.token_jti == current_jti,
                UserSession.revoked_at == None,
            )
            .first()
        )
        if row:
            ip_coarse, raw_ua, device_name = _extract_client_info(request)
            row.last_active_at = now
            row.expires_at = now + expires_delta
            if ip_coarse:
                row.ip_coarse = ip_coarse
            if raw_ua:
                row.user_agent = raw_ua
                row.device_name = device_name
            db.commit()
            _last_active_flush[current_jti] = time.time()
            return create_access_token(
                data={"sub": str(user.id), "tg_id": user.telegram_user_id, "jti": current_jti},
                expires_delta=expires_delta,
            )

    token, _ = create_user_session(db, user, request, expires_delta)
    return token


def is_session_revoked(db: Session, jti: Optional[str]) -> bool:
    """
    Checks if a JWT jti has been revoked in UserSession.
    Tokens without a jti claim are allowed for backwards compatibility with legacy tokens/tests.
    """
    if not jti:
        return False

    now = time.time()
    cached = _revoked_jti_cache.get(jti)
    if cached and now < cached[0]:
        return cached[1]

    row = db.query(UserSession).filter(UserSession.token_jti == jti).first()
    if not row:
        # Unknown jti: cache briefly as valid only if no session tracking row exists yet
        _revoked_jti_cache[jti] = (now + 5.0, False)
        return False

    if row.revoked_at is not None:
        _revoked_jti_cache[jti] = (now + 300.0, True)
        return True

    # Debounced last_active_at update (at most once per 60s per session)
    last_flush = _last_active_flush.get(jti, 0.0)
    if now - last_flush > 60.0:
        row.last_active_at = datetime.now(timezone.utc)
        try:
            db.commit()
        except Exception:
            db.rollback()
        _last_active_flush[jti] = now

    _revoked_jti_cache[jti] = (now + 10.0, False)
    return False
