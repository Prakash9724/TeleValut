import time
from typing import Dict, Optional, Tuple
from fastapi import Depends, HTTPException, Query, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session, make_transient_to_detached
from app.database import get_db
from app.models.user import User
from app.services.crypto import decode_access_token
from app.services.session_service import is_session_revoked

security = HTTPBearer(auto_error=False)

# Short-lived in-memory cache for user sessions to eliminate redundant DB reads on rapid asset requests
_user_cache: Dict[int, Tuple[float, User]] = {}


def _extract_token_payload(
    credentials: Optional[HTTPAuthorizationCredentials],
    token: Optional[str],
) -> Dict:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    raw_token = credentials.credentials if credentials else token
    if not raw_token:
        raise credentials_exception
    try:
        payload = decode_access_token(raw_token)
        if payload.get("sub") is None:
            raise credentials_exception
        return payload
    except Exception:
        raise credentials_exception


def get_current_jti(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    token: Optional[str] = Query(None),
) -> Optional[str]:
    payload = _extract_token_payload(credentials, token)
    return payload.get("jti")


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    token: Optional[str] = Query(None),
    db: Session = Depends(get_db)
) -> User:
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    payload = _extract_token_payload(credentials, token)
    uid = int(payload.get("sub"))
    jti = payload.get("jti")

    if is_session_revoked(db, jti):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been revoked",
            headers={"WWW-Authenticate": "Bearer"},
        )

    cached = _user_cache.get(uid)
    now = time.time()
    if cached and now < cached[0]:
        return db.merge(cached[1], load=False)

    user = db.query(User).filter(User.id == uid).first()
    if user is None:
        raise credentials_exception

    snapshot = User(**{col.name: getattr(user, col.name) for col in User.__table__.columns})
    make_transient_to_detached(snapshot)
    _user_cache[uid] = (now + 15.0, snapshot)
    return user
