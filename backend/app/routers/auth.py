import logging
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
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
from app.services.crypto import create_access_token, encrypt_session
from app.services.telegram_client import (
    get_or_create_storage_channel,
    send_login_code,
    verify_login_2fa,
    verify_login_code,
)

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
async def handle_verify_code(req: VerifyCodeRequest, db: Session = Depends(get_db)):
    """Verifies OTP code and logs in the user (or prompts for 2FA password)."""
    phone = req.phone.strip()
    code = req.code.strip()

    needs_2fa, client, session_str, user_dict = await verify_login_code(
        phone=phone,
        code=code
    )

    if needs_2fa:
        return AuthResponse(
            needs_2fa=True,
            message="2-step verification password is required."
        )

    # Completed login successfully
    user = await _finalize_user_login(client, session_str, user_dict, db)

    token = create_access_token(data={"sub": str(user.id), "tg_id": user.telegram_user_id})
    return AuthResponse(
        access_token=token,
        token_type="bearer",
        needs_2fa=False,
        message="Login successful.",
        user=UserResponse.model_validate(user)
    )


@router.post("/verify-2fa", response_model=AuthResponse)
async def handle_verify_2fa(req: Verify2FARequest, db: Session = Depends(get_db)):
    """Completes login for accounts with 2FA password enabled (supports phone or QR flow)."""
    client, session_str, user_dict = await verify_login_2fa(
        password=req.password,
        phone=req.phone.strip() if req.phone else None,
        qr_id=req.qr_id.strip() if req.qr_id else None
    )

    user = await _finalize_user_login(client, session_str, user_dict, db)

    token = create_access_token(data={"sub": str(user.id), "tg_id": user.telegram_user_id})
    return AuthResponse(
        access_token=token,
        token_type="bearer",
        needs_2fa=False,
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
async def handle_qr_status(qr_id: str, db: Session = Depends(get_db)):
    """Polls status of a QR login session."""
    from app.services.telegram_client import check_qr_login_status
    is_done, needs_2fa, client, session_str, user_dict = await check_qr_login_status(qr_id)

    if not is_done:
        return QRStatusResponse(status="waiting")

    if needs_2fa:
        return QRStatusResponse(status="needs_2fa")

    # Complete user setup
    user = await _finalize_user_login(client, session_str, user_dict, db)
    token = create_access_token(data={"sub": str(user.id), "tg_id": user.telegram_user_id})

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
