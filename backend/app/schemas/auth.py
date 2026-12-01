from typing import Optional
from pydantic import BaseModel, Field


class SendCodeRequest(BaseModel):
    phone: str = Field(..., description="Phone number with country code, e.g. +1234567890")


class SendCodeResponse(BaseModel):
    phone: str
    phone_code_hash: str
    message: str


class VerifyCodeRequest(BaseModel):
    phone: str
    code: str
    keep_signed_in: bool = True


class Verify2FARequest(BaseModel):
    password: str
    phone: Optional[str] = None
    qr_id: Optional[str] = None
    keep_signed_in: bool = True


class QRStartResponse(BaseModel):
    qr_id: str
    token_url: str
    expires_at: Optional[str] = None


class QRStatusResponse(BaseModel):
    status: str  # "waiting" | "needs_2fa" | "needs_totp" | "success"
    access_token: Optional[str] = None
    token_type: str = "bearer"
    needs_totp: bool = False
    pre_auth_token: Optional[str] = None
    user: Optional["UserResponse"] = None


class UserResponse(BaseModel):
    id: int
    telegram_user_id: int
    phone_number: Optional[str] = None
    first_name: Optional[str] = None
    username: Optional[str] = None
    is_premium: bool = False
    storage_channel_id: Optional[int] = None
    totp_enabled: bool = False

    class Config:
        from_attributes = True


class AuthResponse(BaseModel):
    access_token: Optional[str] = None
    token_type: str = "bearer"
    needs_2fa: bool = False
    needs_totp: bool = False
    pre_auth_token: Optional[str] = None
    trusted_device_token: Optional[str] = None
    message: str
    user: Optional[UserResponse] = None

