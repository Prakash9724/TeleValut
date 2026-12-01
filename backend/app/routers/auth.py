from datetime import datetime, timedelta, timezone
import logging
from typing import Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_jti, get_current_user
from app.models.user import User
from app.models.user_session import UserSession
from app.schemas.auth import (
    AuthResponse,
    QRStartResponse,
    QRStatusResponse,
    SendCodeRequest,
    SendCodeResponse,
    UserResponse,
    Verify2FARequest,
    VerifyCodeRequest,
)
from app.services.audit import audit
from app.services.crypto import create_access_token, encrypt_session
from app.services.session_service import (
    create_user_session,
    mark_jti_revoked,
    mark_jtis_revoked,
    refresh_or_create_session,
)
from app.services.telegram_client import (
    get_or_create_storage_channel,
    send_login_code,
    verify_login_2fa,
    verify_login_code,
)
from app.services.totp_service import is_trusted_device_valid

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/send-code", response_model=SendCodeResponse)
async def handle_send_code(req: SendCodeRequest):
    """Initiates Telegram login by sending OTP code to the phone."""
    phone = req.phone.strip()
    phone_code_hash = await send_login_code(phone)

    return SendCodeResponse(
        phone=phone,
        phone_code_hash=phone_code_hash,
        message="Login verification code sent to your Telegram account / SMS."
    )


async def _finalize_user_login(client, session_str: str, user_dict: dict, db: Session) -> User:
    """Helper to persist user, ensure storage channel, and encrypt session."""
    tg_user_id = user_dict["id"]
    encrypted_session = encrypt_session(session_str)

    user = db.query(User).filter(User.telegram_user_id == tg_user_id).first()
    if not user:
        user = User(
            telegram_user_id=tg_user_id,
            phone_number=user_dict.get("phone"),
            first_name=user_dict.get("first_name"),
            username=user_dict.get("username"),
            session_encrypted=encrypted_session,
            is_premium=user_dict.get("is_premium", False)
        )
        db.add(user)
        db.flush()
    else:
        user.session_encrypted = encrypted_session
        user.first_name = user_dict.get("first_name")
        user.username = user_dict.get("username")
        user.is_premium = user_dict.get("is_premium", False)

    # Ensure TeleVault Storage channel exists
    if not user.storage_channel_id:
        try:
            channel_id, access_hash = await get_or_create_storage_channel(client)
            user.storage_channel_id = channel_id
            user.storage_channel_access_hash = access_hash
        except Exception as e:
            logger.error(f"Failed to auto-create storage channel: {e}")
            pass

    db.commit()
    db.refresh(user)
    return user


@router.post("/verify-code", response_model=AuthResponse)
async def handle_verify_code(
    req: VerifyCodeRequest,
    request: Request,
    x_device_token: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """Verifies OTP code and logs in the user (or prompts for 2FA password / TOTP)."""
    phone = req.phone.strip()
    code = req.code.strip()

    needs_2fa, client, session_str, user_dict = await verify_login_code(
        phone=phone,
        code=code
    )

    if needs_2fa:
        return AuthResponse(
            needs_2fa=True,
            needs_totp=False,
            message="2-step verification password is required."
        )

    # Completed Telegram login successfully
    user = await _finalize_user_login(client, session_str, user_dict, db)

    # Check if user has TeleVault TOTP 2FA enabled
    if user.totp_enabled:
        if not is_trusted_device_valid(user.id, x_device_token):
            pre_auth = create_access_token(
                data={"sub": str(user.id), "tg_id": user.telegram_user_id, "scope": "totp_pending"},
                expires_delta=timedelta(minutes=5),
            )
            return AuthResponse(
                needs_2fa=False,
                needs_totp=True,
                pre_auth_token=pre_auth,
                message="TeleVault Authenticator code required.",
            )

    token_ttl = timedelta(days=30) if req.keep_signed_in else timedelta(hours=24)
    token, _ = create_user_session(db=db, user=user, request=request, expires_delta=token_ttl)

    await audit(
        event_type="auth.login",
        severity="info",
        target_type="user",
        target_id=str(user.id),
        user_id=user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
        details={"method": "telegram_otp"},
    )

    return AuthResponse(
        access_token=token,
        token_type="bearer",
        needs_2fa=False,
        needs_totp=False,
        message="Login successful.",
        user=UserResponse.model_validate(user)
    )


@router.post("/verify-2fa", response_model=AuthResponse)
async def handle_verify_2fa(
    req: Verify2FARequest,
    request: Request,
    x_device_token: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """Completes login for accounts with Telegram 2FA password enabled."""
    client, session_str, user_dict = await verify_login_2fa(
        password=req.password,
        phone=req.phone.strip() if req.phone else None,
        qr_id=req.qr_id.strip() if req.qr_id else None
    )

    user = await _finalize_user_login(client, session_str, user_dict, db)

    # Check if user has TeleVault TOTP 2FA enabled
    if user.totp_enabled:
        if not is_trusted_device_valid(user.id, x_device_token):
            pre_auth = create_access_token(
                data={"sub": str(user.id), "tg_id": user.telegram_user_id, "scope": "totp_pending"},
                expires_delta=timedelta(minutes=5),
            )
            return AuthResponse(
                needs_2fa=False,
                needs_totp=True,
                pre_auth_token=pre_auth,
                message="TeleVault Authenticator code required.",
            )

    token_ttl = timedelta(days=30) if req.keep_signed_in else timedelta(hours=24)
    token, _ = create_user_session(db=db, user=user, request=request, expires_delta=token_ttl)

    await audit(
        event_type="auth.login",
        severity="info",
        target_type="user",
        target_id=str(user.id),
        user_id=user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
        details={"method": "telegram_password"},
    )

    return AuthResponse(
        access_token=token,
        token_type="bearer",
        needs_2fa=False,
        needs_totp=False,
        message="2FA verification successful. Logged in.",
        user=UserResponse.model_validate(user)
    )


@router.post("/qr/start", response_model=QRStartResponse)
async def handle_qr_start():
    """Generates a QR code login token for Telegram Desktop link."""
    from app.services.telegram_client import start_qr_login
    result = await start_qr_login()
    return QRStartResponse(**result)


@router.get("/qr/status", response_model=QRStatusResponse)
async def handle_qr_status(
    qr_id: str,
    request: Request,
    keep_signed_in: bool = True,
    x_device_token: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """Polls status of a QR login session."""
    from app.services.telegram_client import check_qr_login_status
    is_done, needs_2fa, client, session_str, user_dict = await check_qr_login_status(qr_id)

    if not is_done:
        return QRStatusResponse(status="waiting")

    if needs_2fa:
        return QRStatusResponse(status="needs_2fa")

    # Complete user setup
    user = await _finalize_user_login(client, session_str, user_dict, db)
    # Disconnect temporary QR login client (subsequent API calls open a clean receive_updates=False client)
    try:
        if client and client.is_connected():
            await client.disconnect()
    except Exception:
        pass

    # Check if user has TeleVault TOTP 2FA enabled
    if user.totp_enabled:
        if not is_trusted_device_valid(user.id, x_device_token):
            pre_auth = create_access_token(
                data={"sub": str(user.id), "tg_id": user.telegram_user_id, "scope": "totp_pending"},
                expires_delta=timedelta(minutes=5),
            )
            return QRStatusResponse(
                status="needs_totp",
                needs_totp=True,
                pre_auth_token=pre_auth,
            )

    token_ttl = timedelta(days=30) if keep_signed_in else timedelta(hours=24)
    token, _ = create_user_session(db=db, user=user, request=request, expires_delta=token_ttl)

    await audit(
        event_type="auth.login",
        severity="info",
        target_type="user",
        target_id=str(user.id),
        user_id=user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
        details={"method": "telegram_qr"},
    )

    return QRStatusResponse(
        status="success",
        access_token=token,
        token_type="bearer",
        user=UserResponse.model_validate(user)
    )


@router.get("/me", response_model=UserResponse)
async def handle_get_me(current_user: User = Depends(get_current_user)):
    """Returns current authenticated user details."""
    return UserResponse.model_validate(current_user)


@router.post("/refresh", response_model=AuthResponse)
async def handle_refresh_token(
    request: Request,
    current_user: User = Depends(get_current_user),
    current_jti: Optional[str] = Depends(get_current_jti),
    db: Session = Depends(get_db),
):
    """Issues a fresh sliding access token for an active authenticated session."""
    new_token = refresh_or_create_session(
        db=db,
        user=current_user,
        current_jti=current_jti,
        request=request,
        expires_delta=timedelta(days=30),
    )
    return AuthResponse(
        access_token=new_token,
        token_type="bearer",
        needs_2fa=False,
        needs_totp=False,
        message="Session refreshed.",
        user=UserResponse.model_validate(current_user),
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def handle_logout(
    request: Request,
    current_user: User = Depends(get_current_user),
    current_jti: Optional[str] = Depends(get_current_jti),
    db: Session = Depends(get_db),
):
    """Revokes the current active session on logout."""
    if current_jti:
        session_row = (
            db.query(UserSession)
            .filter(
                UserSession.user_id == current_user.id,
                UserSession.token_jti == current_jti,
                UserSession.revoked_at == None,
            )
            .first()
        )
        if session_row:
            session_row.revoked_at = datetime.now(timezone.utc)
            db.commit()
        mark_jti_revoked(current_jti)

    await audit(
        event_type="auth.logout",
        severity="info",
        target_type="user",
        target_id=str(current_user.id),
        user_id=current_user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/sessions")
async def list_active_sessions(
    current_user: User = Depends(get_current_user),
    current_jti: Optional[str] = Depends(get_current_jti),
    db: Session = Depends(get_db),
):
    """Lists all non-revoked, non-expired sessions for the current user."""
    now = datetime.now(timezone.utc)
    rows = (
        db.query(UserSession)
        .filter(
            UserSession.user_id == current_user.id,
            UserSession.revoked_at == None,
            UserSession.expires_at > now,
        )
        .order_by(UserSession.last_active_at.desc())
        .all()
    )

    sessions = []
    for s in rows:
        sessions.append({
            "id": s.id,
            "device": s.device_name or "Web Browser",
            "device_name": s.device_name or "Web Browser",
            "ip_address": s.ip_coarse or "Unknown",
            "user_agent": s.user_agent or "",
            "is_current": bool(current_jti and s.token_jti == current_jti),
            "created_at": s.created_at.isoformat() if s.created_at else None,
            "last_active": s.last_active_at.isoformat() if s.last_active_at else None,
            "expires_at": s.expires_at.isoformat() if s.expires_at else None,
        })

    return {"sessions": sessions}


@router.delete("/sessions/other", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_other_sessions(
    request: Request,
    current_user: User = Depends(get_current_user),
    current_jti: Optional[str] = Depends(get_current_jti),
    db: Session = Depends(get_db),
):
    """Revokes all active sessions except the caller's current session."""
    now = datetime.now(timezone.utc)
    query = db.query(UserSession).filter(
        UserSession.user_id == current_user.id,
        UserSession.revoked_at == None,
    )
    if current_jti:
        query = query.filter(UserSession.token_jti != current_jti)

    rows = query.all()
    revoked_jtis = []
    for row in rows:
        row.revoked_at = now
        revoked_jtis.append(row.token_jti)

    if rows:
        db.commit()
        mark_jtis_revoked(revoked_jtis)

    await audit(
        event_type="auth.sessions_revoked_other",
        severity="notice",
        target_type="user",
        target_id=str(current_user.id),
        user_id=current_user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
        details={"revoked_count": len(rows)},
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_session(
    session_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Revokes a specific user session by ID."""
    row = (
        db.query(UserSession)
        .filter(
            UserSession.id == session_id,
            UserSession.user_id == current_user.id,
            UserSession.revoked_at == None,
        )
        .first()
    )
    if not row:
        raise HTTPException(status_code=404, detail="Session not found")

    row.revoked_at = datetime.now(timezone.utc)
    jti = row.token_jti
    db.commit()
    mark_jti_revoked(jti)

    await audit(
        event_type="auth.session_revoked",
        severity="notice",
        target_type="session",
        target_id=session_id,
        user_id=current_user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
