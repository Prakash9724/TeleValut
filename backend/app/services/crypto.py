import base64
import hashlib
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional
import jwt
from cryptography.fernet import Fernet
from app.config import get_settings

settings = get_settings()


def get_fernet_key(secret: Optional[str] = None) -> bytes:
    key_src = secret or settings.SECRET_KEY
    # Create deterministic 32-byte urlsafe base64 key from secret
    digest = hashlib.sha256(key_src.encode("utf-8")).digest()
    return base64.urlsafe_b64encode(digest)


def encrypt_session(session_str: str, secret: Optional[str] = None) -> str:
    key = get_fernet_key(secret)
    f = Fernet(key)
    return f.encrypt(session_str.encode("utf-8")).decode("utf-8")


def decrypt_session(encrypted_session: str, secret: Optional[str] = None) -> str:
    key = get_fernet_key(secret)
    f = Fernet(key)
    return f.decrypt(encrypted_session.encode("utf-8")).decode("utf-8")


def create_access_token(data: Dict[str, Any], expires_delta: Optional[timedelta] = None) -> str:
    to_encode = data.copy()
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(minutes=settings.JWT_ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> Dict[str, Any]:
    return jwt.decode(token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])

