"""
TOTP Two-Factor Authentication & Trusted Devices Router (Feature T1-4).

Endpoints:
- GET    /api/auth/2fa/setup            - Generate 160-bit secret and QR code data URI
- POST   /api/auth/2fa/enable           - Confirm code, enable 2FA, issue 10 single-use recovery codes
- POST   /api/auth/2fa/disable          - Disable 2FA (requires step-up authentication)
- POST   /api/auth/2fa/verify           - Verify TOTP or recovery code (login or step-up)
- GET    /api/auth/2fa/status           - Current 2FA status and unused recovery code count
- POST   /api/auth/2fa/recovery/regenerate - Generate fresh recovery codes (requires step-up)
- GET    /api/auth/2fa/trusted-devices  - List user's active trusted devices
- DELETE /api/auth/2fa/trusted-devices/{device_id} - Revoke a trusted device
- POST   /api/auth/2fa/step-up          - Issue 5-minute step-up verification token
"""

from datetime import datetime, timedelta, timezone
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.totp import TotpRecoveryCode, TrustedDevice
from app.models.user import User
from app.schemas.auth import AuthResponse, UserResponse
from app.services.audit import audit
from app.services.crypto import (
    create_access_token,
    decode_access_token,
    decrypt_session,
    encrypt_session,
)
from app.services.session_service import create_user_session
from app.services.totp_service import (
    check_user_lockout,
    create_trusted_device,
    generate_qr_data_uri,
    generate_recovery_codes,
    generate_totp_secret,
    get_provisioning_uri,
    hash_device_token,
    hash_recovery_code,
    is_trusted_device_valid,
    issue_step_up_token,
    record_failed_attempt,
    reset_failed_attempts,
    verify_and_consume_recovery_code,
    verify_step_up_token,
    verify_totp_code,
)

logger = logging.getLogger("televault.totp_router")
router = APIRouter(prefix="/auth/2fa", tags=["2FA"])


# ------------------------------------------------------------------------------
# Request & Response Schemas
# ------------------------------------------------------------------------------

class TotpEnableRequest(BaseModel):
    secret: str = Field(..., min_length=16)
    code: str = Field(..., min_length=6, max_length=6)


class TotpVerifyRequest(BaseModel):
    code: str = Field(..., min_length=6)
    is_recovery: bool = False
    trust_device: bool = False
    device_name: Optional[str] = None
    pre_auth_token: Optional[str] = None


class StepUpRequest(BaseModel):
    code: str = Field(..., min_length=6)
    is_recovery: bool = False


# ------------------------------------------------------------------------------
# Endpoints
# ------------------------------------------------------------------------------

@router.get("/status")
def get_totp_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns 2FA enablement status, recovery codes count, and trusted devices count."""
    unused_codes = 0
    if current_user.totp_enabled:
        unused_codes = db.query(TotpRecoveryCode).filter(
            TotpRecoveryCode.user_id == current_user.id,
            TotpRecoveryCode.is_used == False,
        ).count()

    trusted_count = db.query(TrustedDevice).filter(
        TrustedDevice.user_id == current_user.id,
        TrustedDevice.expires_at > datetime.now(timezone.utc),
    ).count()

    return {
        "totp_enabled": current_user.totp_enabled,
        "recovery_codes_remaining": unused_codes,
        "trusted_devices_count": trusted_count,
        "audit_retention_days": current_user.audit_retention_days,
        "send_telegram_alerts": current_user.send_telegram_alerts,
    }


@router.get("/setup")
def start_totp_setup(
    current_user: User = Depends(get_current_user),
):
    """
    Generates a new TOTP secret, manual entry key, and SVG QR code data URI.
    Does not enable 2FA until user verifies the first 6-digit code.
    """
    secret = generate_totp_secret()
    username = current_user.username or current_user.phone_number or f"User_{current_user.id}"
    uri = get_provisioning_uri(secret, username)
    qr_data_uri = generate_qr_data_uri(uri)

    return {
        "secret": secret,
        "manual_key": secret,
        "provisioning_uri": uri,
        "qr_data_uri": qr_data_uri,
    }


@router.post("/enable")
async def confirm_and_enable_totp(
    req: TotpEnableRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Validates code against proposed secret, stores secret encrypted at rest,
    enables 2FA, and generates 10 single-use recovery codes.
    """
    is_valid, counter, err = verify_totp_code(req.secret, req.code, current_user.totp_last_counter)
    if not is_valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=err or "Invalid authentication code. Please check your authenticator clock.",
        )

    # Encrypt secret at rest (Rule 5)
    encrypted_sec = encrypt_session(req.secret)

    # Generate 10 single-use recovery codes
    raw_recovery_codes = generate_recovery_codes(10)

    # Delete any previous recovery codes
    db.query(TotpRecoveryCode).filter(TotpRecoveryCode.user_id == current_user.id).delete()

    for code in raw_recovery_codes:
        c_hash = hash_recovery_code(code, current_user.id)
        db.add(TotpRecoveryCode(user_id=current_user.id, code_hash=c_hash))

    current_user.totp_enabled = True
    current_user.totp_secret_encrypted = encrypted_sec
    current_user.totp_last_counter = counter
    current_user.totp_failed_attempts = 0
    current_user.totp_locked_until = None
    db.commit()

    await audit(
        event_type="auth.2fa_enabled",
        severity="notice",
        target_type="user",
        target_id=str(current_user.id),
        details={"status": "enabled"},
        user_id=current_user.id,
    )

    return {
        "message": "Two-factor authentication successfully enabled.",
        "recovery_codes": raw_recovery_codes,
    }


@router.post("/disable")
async def disable_totp(
    req: StepUpRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Disables 2FA. Requires a valid TOTP code or recovery code for step-up security.
    """
    if not current_user.totp_enabled or not current_user.totp_secret_encrypted:
        raise HTTPException(status_code=400, detail="2FA is not currently enabled.")

    # Verify code
    verified = False
    if req.is_recovery:
        verified = verify_and_consume_recovery_code(current_user.id, req.code)
    else:
        plain_secret = decrypt_session(current_user.totp_secret_encrypted)
        is_valid, counter, _ = verify_totp_code(plain_secret, req.code, current_user.totp_last_counter)
        if is_valid:
            current_user.totp_last_counter = counter
            verified = True

    if not verified:
        raise HTTPException(status_code=400, detail="Invalid verification code.")

    # Disable 2FA and remove recovery codes
    current_user.totp_enabled = False
    current_user.totp_secret_encrypted = None
    db.query(TotpRecoveryCode).filter(TotpRecoveryCode.user_id == current_user.id).delete()
    db.commit()

    await audit(
        event_type="auth.2fa_disabled",
        severity="warning",
        target_type="user",
        target_id=str(current_user.id),
        details={"status": "disabled"},
        user_id=current_user.id,
    )

    return {"message": "Two-factor authentication has been disabled."}


@router.post("/verify")
async def verify_totp_login(
    req: TotpVerifyRequest,
    request: Request,
    authorization: Optional[str] = Header(None),
    x_device_token: Optional[str] = Header(None),
    db: Session = Depends(get_db),
):
    """
    Second-factor verification step during login or session upgrade.
    Supports 6-digit TOTP code or single-use recovery code.
    Enforces rate-limiting lockout and anti-replay protection.
    """
    # Resolve pre_auth_token
    token_to_decode = req.pre_auth_token
    if not token_to_decode and authorization and authorization.startswith("Bearer "):
        token_to_decode = authorization.replace("Bearer ", "").strip()

    if not token_to_decode:
        raise HTTPException(status_code=401, detail="Authentication token required for 2FA verification.")

    try:
        payload = decode_access_token(token_to_decode)
        user_id = int(payload.get("sub"))
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired authentication token.")

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    client_ip = request.client.host if request.client else None
    user_agent = request.headers.get("user-agent", "")

    # Check lockout
    is_locked, remaining_sec = check_user_lockout(user)
    if is_locked:
        mins = max(1, remaining_sec // 60)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many failed 2FA attempts. Account locked for {mins} more minutes.",
        )

    # Verification logic
    verified = False
    used_recovery = False

    if req.is_recovery:
        verified = verify_and_consume_recovery_code(user.id, req.code)
        used_recovery = True
    else:
        if not user.totp_secret_encrypted:
            raise HTTPException(status_code=400, detail="2FA is not enabled on this account.")
        plain_secret = decrypt_session(user.totp_secret_encrypted)
        is_valid, counter, err = verify_totp_code(plain_secret, req.code, user.totp_last_counter)
        if is_valid:
            user.totp_last_counter = counter
            verified = True
        else:
            logger.warning(f"TOTP code check failed for user {user.id}: {err}")

    if not verified:
        attempts, lockout = record_failed_attempt(user.id)
        await audit(
            event_type="auth.2fa_failed",
            severity="warning" if lockout else "notice",
            target_type="user",
            target_id=str(user.id),
            details={"attempts": attempts, "locked_out": bool(lockout), "is_recovery": req.is_recovery},
            user_id=user.id,
            ip_address=client_ip,
            user_agent=user_agent,
            result="failed",
        )
        if lockout:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many failed 2FA attempts. Account locked for 15 minutes.",
            )
        raise HTTPException(status_code=400, detail="Invalid authentication code.")

    # Success: Reset failed attempts
    reset_failed_attempts(user.id)

    # Trusted device registration if requested
    trusted_token = None
    if req.trust_device:
        device_name = req.device_name or "Trusted Web Browser"
        trusted_token = create_trusted_device(
            user_id=user.id,
            device_name=device_name,
            ip_coarse=client_ip,
            user_agent_summary=user_agent,
        )

    # Issue full session token
    full_token, _ = create_user_session(
        db=db,
        user=user,
        request=request,
        expires_delta=timedelta(days=30),
    )

    await audit(
        event_type="auth.2fa_success" if not used_recovery else "auth.recovery_code_used",
        severity="notice" if used_recovery else "info",
        target_type="user",
        target_id=str(user.id),
        details={"used_recovery": used_recovery, "device_trusted": bool(trusted_token)},
        user_id=user.id,
        ip_address=client_ip,
        user_agent=user_agent,
        result="success",
    )

    return AuthResponse(
        access_token=full_token,
        token_type="bearer",
        needs_2fa=False,
        needs_totp=False,
        trusted_device_token=trusted_token,
        message="Two-factor authentication verified successfully.",
        user=UserResponse.model_validate(user),
    )


@router.post("/step-up")
async def step_up_authenticate(
    req: StepUpRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Validates current TOTP or recovery code and issues a 5-minute step-up token
    for executing dangerous/protected operations.
    """
    client_ip = request.client.host if request.client else None
    user_agent = request.headers.get("user-agent", "")

    verified = False
    if req.is_recovery:
        verified = verify_and_consume_recovery_code(current_user.id, req.code)
    else:
        if not current_user.totp_secret_encrypted:
            # If 2FA not enabled, step-up passes automatically
            return {"step_up_token": issue_step_up_token(current_user.id), "expires_in_minutes": 5}

        plain_secret = decrypt_session(current_user.totp_secret_encrypted)
        is_valid, counter, _ = verify_totp_code(plain_secret, req.code, current_user.totp_last_counter)
        if is_valid:
            current_user.totp_last_counter = counter
            db.commit()
            verified = True

    if not verified:
        await audit(
            event_type="auth.step_up_failed",
            severity="warning",
            target_type="user",
            target_id=str(current_user.id),
            user_id=current_user.id,
            ip_address=client_ip,
            user_agent=user_agent,
            result="failed",
        )
        raise HTTPException(status_code=400, detail="Invalid verification code for step-up.")

    token = issue_step_up_token(current_user.id)
    await audit(
        event_type="auth.step_up_success",
        severity="info",
        target_type="user",
        target_id=str(current_user.id),
        user_id=current_user.id,
        ip_address=client_ip,
        user_agent=user_agent,
        result="success",
    )
    return {"step_up_token": token, "expires_in_minutes": 5}


@router.post("/recovery/regenerate")
async def regenerate_recovery_codes(
    req: StepUpRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Regenerates 10 single-use recovery codes. Requires step-up verification.
    """
    if not current_user.totp_enabled:
        raise HTTPException(status_code=400, detail="2FA is not enabled.")

    plain_secret = decrypt_session(current_user.totp_secret_encrypted)
    is_valid, counter, _ = verify_totp_code(plain_secret, req.code, current_user.totp_last_counter)
    if not is_valid:
        raise HTTPException(status_code=400, detail="Invalid verification code.")

    current_user.totp_last_counter = counter
    # Invalidate old codes
    db.query(TotpRecoveryCode).filter(TotpRecoveryCode.user_id == current_user.id).delete()

    new_codes = generate_recovery_codes(10)
    for code in new_codes:
        c_hash = hash_recovery_code(code, current_user.id)
        db.add(TotpRecoveryCode(user_id=current_user.id, code_hash=c_hash))
    db.commit()

    await audit(
        event_type="auth.recovery_codes_regenerated",
        severity="notice",
        target_type="user",
        target_id=str(current_user.id),
        user_id=current_user.id,
    )

    return {"message": "Generated 10 new recovery codes.", "recovery_codes": new_codes}


@router.get("/trusted-devices")
def list_trusted_devices(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists user's active trusted devices."""
    devices = db.query(TrustedDevice).filter(
        TrustedDevice.user_id == current_user.id,
        TrustedDevice.expires_at > datetime.now(timezone.utc),
    ).order_by(TrustedDevice.created_at.desc()).all()

    return {
        "devices": [
            {
                "id": d.id,
                "device_name": d.device_name,
                "ip_coarse": d.ip_coarse,
                "user_agent_summary": d.user_agent_summary,
                "expires_at": d.expires_at.isoformat(),
                "last_used_at": d.last_used_at.isoformat() if d.last_used_at else None,
                "created_at": d.created_at.isoformat(),
            }
            for d in devices
        ]
    }


@router.delete("/trusted-devices/{device_id}")
async def revoke_trusted_device(
    device_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Revokes a trusted device."""
    dev = db.query(TrustedDevice).filter(
        TrustedDevice.id == device_id,
        TrustedDevice.user_id == current_user.id,
    ).first()
    if not dev:
        raise HTTPException(status_code=404, detail="Trusted device not found.")

    name = dev.device_name
    db.delete(dev)
    db.commit()

    await audit(
        event_type="auth.trusted_device_revoked",
        severity="notice",
        target_type="device",
        target_id=device_id,
        target_label=name,
        user_id=current_user.id,
    )

    return {"message": "Trusted device revoked.", "device_id": device_id}
