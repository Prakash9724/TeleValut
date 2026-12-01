from collections import defaultdict
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import logging
import os
import secrets
import tempfile
import time
from typing import Any, Dict, List, Optional, Tuple
import uuid
import zipfile
import aiofiles
from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse as StarletteFileResponse, JSONResponse, StreamingResponse
import jwt
from pydantic import BaseModel
from sqlalchemy.orm import Session
from app.config import get_settings
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder
from app.models.share_link import ShareLink
from app.models.user import User
from app.services.audit import audit
from app.services.disk_cache import disk_cache
from app.services.telegram_client import get_channel_entity, get_user_client, stream_telegram_file

logger = logging.getLogger(__name__)
settings = get_settings()
router = APIRouter(tags=["share"])

# In-memory rate limiter for wrong share passwords: (token, ip) -> [timestamps]
_share_fail_attempts: Dict[Tuple[str, str], List[float]] = defaultdict(list)
MAX_SHARE_FAILURES = 5
FAIL_WINDOW_SECONDS = 300


def _hash_share_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 100_000)
    return f"pbkdf2_sha256${salt}${digest.hex()}"


def _verify_share_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored_hash.split("$", 2)
        if scheme != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 100_000)
        return hmac.compare_digest(digest.hex(), hash_hex)
    except Exception:
        return False


def _create_share_unlock_token(share_token: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(hours=1)
    return jwt.encode(
        {"share_token": share_token, "exp": expire, "scope": "share_unlock"},
        settings.SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM,
    )


def _verify_share_unlock_token(unlock_token: str, expected_share_token: str) -> bool:
    try:
        payload = jwt.decode(unlock_token, settings.SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
        return payload.get("scope") == "share_unlock" and payload.get("share_token") == expected_share_token
    except Exception:
        return False


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _check_rate_limit(token: str, ip: str) -> None:
    now = time.time()
    key = (token, ip)
    recent = [ts for ts in _share_fail_attempts[key] if now - ts < FAIL_WINDOW_SECONDS]
    _share_fail_attempts[key] = recent
    if len(recent) >= MAX_SHARE_FAILURES:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many incorrect password attempts. Try again in 5 minutes.",
            headers={"Retry-After": str(FAIL_WINDOW_SECONDS)},
        )


def _record_password_failure(token: str, ip: str) -> None:
    now = time.time()
    key = (token, ip)
    recent = [ts for ts in _share_fail_attempts[key] if now - ts < FAIL_WINDOW_SECONDS]
    recent.append(now)
    _share_fail_attempts[key] = recent


def _clear_password_failures(token: str, ip: str) -> None:
    _share_fail_attempts.pop((token, ip), None)


class CreateShareRequest(BaseModel):
    file_id: Optional[str] = None
    folder_id: Optional[str] = None
    expires_at: Optional[datetime] = None
    expires_in_days: Optional[int] = None
    password: Optional[str] = None
    allow_download: bool = True


class VerifySharePasswordRequest(BaseModel):
    password: str


def _serialize_share_link(
    link: ShareLink,
    file_obj: Optional[FileModel] = None,
    folder_obj: Optional[Folder] = None,
) -> Dict[str, Any]:
    now = datetime.now(timezone.utc)
    exp_utc = _as_utc(link.expires_at)
    is_expired = bool(exp_utc and exp_utc <= now)
    is_folder = bool(link.folder_id)
    item_name = (
        folder_obj.name if folder_obj
        else (file_obj.name if file_obj else "Deleted Item")
    )
    return {
        "id": link.id,
        "token": link.token,
        "file_id": link.file_id,
        "folder_id": link.folder_id,
        "is_folder": is_folder,
        "item_name": item_name,
        "size": file_obj.size if file_obj else None,
        "mime_type": "inode/directory" if is_folder else (file_obj.mime_type if file_obj else None),
        "has_password": bool(link.password_hash),
        "allow_download": bool(link.allow_download),
        "views_count": int(link.views_count or 0),
        "is_revoked": bool(link.is_revoked),
        "is_expired": is_expired,
        "expires_at": link.expires_at.isoformat() if link.expires_at else None,
        "created_at": link.created_at.isoformat() if link.created_at else None,
        "share_url": f"/s/{link.token}",
    }


def _resolve_active_share(
    token: str,
    db: Session,
) -> Tuple[ShareLink, Optional[FileModel], Optional[Folder]]:
    link = db.query(ShareLink).filter(ShareLink.token == token).first()
    if not link:
        raise HTTPException(status_code=404, detail="Share link not found")

    now = datetime.now(timezone.utc)
    exp_utc = _as_utc(link.expires_at)
    if link.is_revoked:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Share link has been revoked")
    if exp_utc and exp_utc <= now:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Share link has expired")

    file_obj = None
    folder_obj = None
    if link.file_id:
        file_obj = (
            db.query(FileModel)
            .filter(
                FileModel.id == link.file_id,
                FileModel.deleted_at == None,
                FileModel.is_locked == False,
            )
            .first()
        )
        if not file_obj:
            raise HTTPException(status_code=status.HTTP_410_GONE, detail="Shared file is no longer available")
    elif link.folder_id:
        folder_obj = (
            db.query(Folder)
            .filter(
                Folder.id == link.folder_id,
                Folder.deleted_at == None,
                Folder.is_locked == False,
            )
            .first()
        )
        if not folder_obj:
            raise HTTPException(status_code=status.HTTP_410_GONE, detail="Shared folder is no longer available")
    else:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Share target missing")

    return link, file_obj, folder_obj


def _authorize_share_access(
    link: ShareLink,
    request: Request,
    x_share_password: Optional[str],
    unlock: Optional[str],
    password_param: Optional[str],
    body_password: Optional[str] = None,
) -> Tuple[bool, Optional[str]]:
    """
    Returns (is_authorized, unlock_token_or_none).
    Raises 429 on lockout or 401 when password is wrong/missing.
    """
    if not link.password_hash:
        return True, None

    if unlock and _verify_share_unlock_token(unlock, link.token):
        return True, unlock

    candidate = body_password or x_share_password or password_param
    if not candidate:
        return False, None

    ip = _client_ip(request)
    _check_rate_limit(link.token, ip)
    if _verify_share_password(candidate, link.password_hash):
        _clear_password_failures(link.token, ip)
        return True, _create_share_unlock_token(link.token)

    _record_password_failure(link.token, ip)
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incorrect share password")


def _build_public_share_payload(
    link: ShareLink,
    file_obj: Optional[FileModel],
    folder_obj: Optional[Folder],
    db: Session,
    unlock_token: Optional[str],
) -> Dict[str, Any]:
    if file_obj:
        item = {
            "id": file_obj.id,
            "name": file_obj.name,
            "is_folder": False,
            "size": file_obj.size,
            "mime_type": file_obj.mime_type,
            "sha256": file_obj.sha256,
            "has_thumbnail": file_obj.has_thumbnail,
            "created_at": file_obj.created_at.isoformat() if file_obj.created_at else None,
        }
    else:
        children = (
            db.query(FileModel)
            .filter(
                FileModel.user_id == link.user_id,
                FileModel.folder_id == folder_obj.id,
                FileModel.deleted_at == None,
                FileModel.is_locked == False,
            )
            .order_by(FileModel.name.asc())
            .all()
        )
        total_size = sum(int(c.size or 0) for c in children)
        item = {
            "id": folder_obj.id,
            "name": folder_obj.name,
            "is_folder": True,
            "size": total_size,
            "mime_type": "inode/directory",
            "created_at": folder_obj.created_at.isoformat() if folder_obj.created_at else None,
            "files": [
                {
                    "id": c.id,
                    "name": c.name,
                    "size": c.size,
                    "mime_type": c.mime_type,
                    "created_at": c.created_at.isoformat() if c.created_at else None,
                }
                for c in children
            ],
        }

    suffix = f"?unlock={unlock_token}" if unlock_token else ""
    return {
        "id": link.id,
        "token": link.token,
        "item": item,
        "allow_download": bool(link.allow_download),
        "expires_at": link.expires_at.isoformat() if link.expires_at else None,
        "views_count": int(link.views_count or 0),
        "requires_password": bool(link.password_hash),
        "unlock_token": unlock_token,
        "download_url": f"/api/s/{link.token}/download{suffix}" if link.allow_download else None,
        "stream_url": None if folder_obj else f"/api/s/{link.token}/stream{suffix}",
    }


@router.post("/share", status_code=status.HTTP_201_CREATED)
async def create_share_link(
    req: CreateShareRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Creates a public share link for a user's file or folder."""
    if bool(req.file_id) == bool(req.folder_id):
        raise HTTPException(status_code=400, detail="Provide either file_id or folder_id")

    file_obj = None
    folder_obj = None
    if req.file_id:
        file_obj = (
            db.query(FileModel)
            .filter(
                FileModel.id == req.file_id,
                FileModel.user_id == current_user.id,
                FileModel.deleted_at == None,
            )
            .first()
        )
        if not file_obj:
            raise HTTPException(status_code=404, detail="File not found")
        if file_obj.is_locked:
            raise HTTPException(status_code=400, detail="Locked Vault files cannot be shared")
    else:
        folder_obj = (
            db.query(Folder)
            .filter(
                Folder.id == req.folder_id,
                Folder.user_id == current_user.id,
                Folder.deleted_at == None,
            )
            .first()
        )
        if not folder_obj:
            raise HTTPException(status_code=404, detail="Folder not found")
        if folder_obj.is_locked:
            raise HTTPException(status_code=400, detail="Locked Vault folders cannot be shared")

    expires_at = req.expires_at
    if expires_at is None and req.expires_in_days is not None and req.expires_in_days > 0:
        expires_at = datetime.now(timezone.utc) + timedelta(days=req.expires_in_days)

    pw_hash = _hash_share_password(req.password) if (req.password and req.password.strip()) else None

    link = ShareLink(
        id=str(uuid.uuid4()),
        user_id=current_user.id,
        file_id=file_obj.id if file_obj else None,
        folder_id=folder_obj.id if folder_obj else None,
        token=secrets.token_urlsafe(24),
        expires_at=expires_at,
        password_hash=pw_hash,
        allow_download=req.allow_download,
        views_count=0,
        is_revoked=False,
    )
    db.add(link)
    db.commit()
    db.refresh(link)

    await audit(
        event_type="share.created",
        severity="info",
        target_type="folder" if folder_obj else "file",
        target_id=folder_obj.id if folder_obj else file_obj.id,
        user_id=current_user.id,
        ip_address=_client_ip(request),
        user_agent=request.headers.get("user-agent", ""),
        details={"share_id": link.id, "has_password": bool(pw_hash), "allow_download": bool(link.allow_download)},
    )

    return _serialize_share_link(link, file_obj=file_obj, folder_obj=folder_obj)


@router.get("/share")
def list_share_links(
    include_revoked: bool = Query(False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists share links created by the current user."""
    query = db.query(ShareLink).filter(ShareLink.user_id == current_user.id)
    if not include_revoked:
        query = query.filter(ShareLink.is_revoked == False)

    links = query.order_by(ShareLink.created_at.desc()).all()
    file_ids = [l.file_id for l in links if l.file_id]
    folder_ids = [l.folder_id for l in links if l.folder_id]

    file_map = {}
    if file_ids:
        files = db.query(FileModel).filter(FileModel.id.in_(file_ids)).all()
        file_map = {f.id: f for f in files}

    folder_map = {}
    if folder_ids:
        folders = db.query(Folder).filter(Folder.id.in_(folder_ids)).all()
        folder_map = {f.id: f for f in folders}

    serialized = [
        _serialize_share_link(
            l,
            file_obj=file_map.get(l.file_id) if l.file_id else None,
            folder_obj=folder_map.get(l.folder_id) if l.folder_id else None,
        )
        for l in links
    ]
    return {"links": serialized, "total": len(serialized)}


@router.delete("/share/{share_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_share_link(
    share_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Revokes a share link."""
    link = (
        db.query(ShareLink)
        .filter(ShareLink.id == share_id, ShareLink.user_id == current_user.id)
        .first()
    )
    if not link:
        raise HTTPException(status_code=404, detail="Share link not found")

    link.is_revoked = True
    db.commit()

    await audit(
        event_type="share.revoked",
        severity="info",
        target_type="share",
        target_id=share_id,
        user_id=current_user.id,
        ip_address=_client_ip(request),
        user_agent=request.headers.get("user-agent", ""),
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/s/{token}")
def get_public_share(
    token: str,
    request: Request,
    x_share_password: Optional[str] = Header(None, alias="X-Share-Password"),
    unlock: Optional[str] = Query(None),
    password: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Public metadata endpoint for a share token."""
    link, file_obj, folder_obj = _resolve_active_share(token, db)
    authorized, unlock_token = _authorize_share_access(
        link, request, x_share_password, unlock, password
    )
    if not authorized:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"detail": "Password required", "requires_password": True},
        )

    link.views_count = int(link.views_count or 0) + 1
    db.commit()
    db.refresh(link)

    return _build_public_share_payload(link, file_obj, folder_obj, db, unlock_token)


@router.post("/s/{token}")
def verify_public_share_password(
    token: str,
    request: Request,
    req: VerifySharePasswordRequest = Body(...),
    db: Session = Depends(get_db),
):
    """Verifies password for a protected share link and returns share metadata + unlock_token."""
    link, file_obj, folder_obj = _resolve_active_share(token, db)
    authorized, unlock_token = _authorize_share_access(
        link, request, None, None, None, body_password=req.password
    )
    if not authorized:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password required")

    link.views_count = int(link.views_count or 0) + 1
    db.commit()
    db.refresh(link)

    return _build_public_share_payload(link, file_obj, folder_obj, db, unlock_token)


async def _serve_public_file(
    file_obj: FileModel,
    owner: User,
    disposition: str,
    range_header: Optional[str],
    db: Session,
):
    file_id = file_obj.id
    f_name = file_obj.name
    f_mime = file_obj.mime_type or "application/octet-stream"
    f_channel_id = file_obj.tg_channel_id
    f_msg_id = file_obj.tg_message_id
    file_size = file_obj.size

    status_code = status.HTTP_200_OK
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f'{disposition}; filename="{f_name}"',
        "Content-Type": f_mime,
    }

    offset = 0
    limit = None
    if disposition == "inline" and range_header and range_header.strip().startswith("bytes="):
        range_spec = range_header.strip()[6:]
        parts = range_spec.split("-")
        try:
            start = int(parts[0]) if parts[0] else 0
            end = int(parts[1]) if len(parts) > 1 and parts[1] else file_size - 1
            if start < file_size:
                end = min(end, file_size - 1)
                offset = start
                limit = (end - start) + 1
                status_code = status.HTTP_206_PARTIAL_CONTENT
                headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
                headers["Content-Length"] = str(limit)
        except (ValueError, IndexError):
            pass

    if status_code == status.HTTP_200_OK:
        headers["Content-Length"] = str(file_size)

    # Rule 1: close DB session before streaming from Telegram or disk
    db.close()

    cached_path = disk_cache.get(file_id)
    if cached_path and os.path.exists(cached_path):
        if disposition == "attachment" and offset == 0:
            return StarletteFileResponse(cached_path, media_type=f_mime, headers=headers)

        async def file_slice_generator():
            async with aiofiles.open(cached_path, "rb") as f:
                await f.seek(offset)
                remaining = limit if limit is not None else file_size - offset
                while remaining > 0:
                    chunk = await f.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk

        return StreamingResponse(file_slice_generator(), status_code=status_code, headers=headers, media_type=f_mime)

    client = await get_user_client(owner)
    channel_peer = await get_channel_entity(client, owner, f_channel_id)
    file_stream = stream_telegram_file(
        client=client,
        channel_peer=channel_peer,
        message_id=f_msg_id,
        offset=offset,
        limit=limit,
        chunk_size=1024 * 1024,
    )
    return StreamingResponse(file_stream, status_code=status_code, headers=headers, media_type=f_mime)


@router.get("/s/{token}/download")
async def download_public_share(
    token: str,
    request: Request,
    file_id: Optional[str] = Query(None),
    x_share_password: Optional[str] = Header(None, alias="X-Share-Password"),
    unlock: Optional[str] = Query(None),
    password: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Downloads a publicly shared file or folder (as ZIP or single child file via ?file_id=)."""
    link, file_obj, folder_obj = _resolve_active_share(token, db)
    authorized, _ = _authorize_share_access(link, request, x_share_password, unlock, password)
    if not authorized:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password required")
    if not link.allow_download:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Downloads are disabled for this link")

    owner = db.query(User).filter(User.id == link.user_id).first()
    if not owner:
        raise HTTPException(status_code=404, detail="Share owner not found")

    if file_obj:
        return await _serve_public_file(file_obj, owner, "attachment", None, db)

    # Folder share: either download one specific child file or zip all direct non-locked files
    if file_id:
        child = (
            db.query(FileModel)
            .filter(
                FileModel.id == file_id,
                FileModel.user_id == link.user_id,
                FileModel.folder_id == folder_obj.id,
                FileModel.deleted_at == None,
                FileModel.is_locked == False,
            )
            .first()
        )
        if not child:
            raise HTTPException(status_code=404, detail="File not found in shared folder")
        return await _serve_public_file(child, owner, "attachment", None, db)

    children = (
        db.query(FileModel)
        .filter(
            FileModel.user_id == link.user_id,
            FileModel.folder_id == folder_obj.id,
            FileModel.deleted_at == None,
            FileModel.is_locked == False,
        )
        .all()
    )
    folder_name = folder_obj.name or "shared_folder"
    file_specs = [
        (c.id, c.name, c.tg_channel_id, c.tg_message_id)
        for c in children
    ]
    db.close()

    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".zip")
    tmp_path = tmp.name
    tmp.close()

    try:
        client = await get_user_client(owner) if any(not disk_cache.get(spec[0]) for spec in file_specs) else None
        with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            used_names = set()
            for f_id, f_name, f_channel_id, f_msg_id in file_specs:
                arc_name = f_name
                idx = 1
                while arc_name in used_names:
                    base, ext = os.path.splitext(f_name)
                    arc_name = f"{base} ({idx}){ext}"
                    idx += 1
                used_names.add(arc_name)

                cached = disk_cache.get(f_id)
                if cached and os.path.exists(cached):
                    zf.write(cached, arcname=arc_name)
                elif client and f_msg_id:
                    channel_peer = await get_channel_entity(client, owner, f_channel_id)
                    part_tmp = tempfile.NamedTemporaryFile(delete=False)
                    part_path = part_tmp.name
                    try:
                        async for chunk in stream_telegram_file(
                            client=client,
                            channel_peer=channel_peer,
                            message_id=f_msg_id,
                            chunk_size=1024 * 1024,
                        ):
                            part_tmp.write(chunk)
                        part_tmp.close()
                        zf.write(part_path, arcname=arc_name)
                    finally:
                        try:
                            if not part_tmp.closed:
                                part_tmp.close()
                            if os.path.exists(part_path):
                                os.remove(part_path)
                        except OSError:
                            pass
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise

    async def zip_stream_and_cleanup():
        try:
            async with aiofiles.open(tmp_path, "rb") as zhandle:
                while True:
                    chunk = await zhandle.read(1024 * 1024)
                    if not chunk:
                        break
                    yield chunk
        finally:
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass

    zip_size = os.path.getsize(tmp_path)
    return StreamingResponse(
        zip_stream_and_cleanup(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{folder_name}.zip"',
            "Content-Length": str(zip_size),
        },
    )


@router.get("/s/{token}/stream")
async def stream_public_share(
    token: str,
    request: Request,
    range: Optional[str] = Header(None),
    x_share_password: Optional[str] = Header(None, alias="X-Share-Password"),
    unlock: Optional[str] = Query(None),
    password: Optional[str] = Query(None),
    db: Session = Depends(get_db),
):
    """Streams media preview for a publicly shared file (with HTTP 206 Range support)."""
    link, file_obj, _ = _resolve_active_share(token, db)
    authorized, _ = _authorize_share_access(link, request, x_share_password, unlock, password)
    if not authorized:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Password required")
    if not file_obj:
        raise HTTPException(status_code=400, detail="Folder shares cannot be streamed directly")

    owner = db.query(User).filter(User.id == link.user_id).first()
    if not owner:
        raise HTTPException(status_code=404, detail="Share owner not found")

    return await _serve_public_file(file_obj, owner, "inline", range, db)
