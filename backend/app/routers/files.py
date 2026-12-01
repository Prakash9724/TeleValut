import asyncio
import hashlib
import os
import uuid
from datetime import datetime, timezone
from typing import List, Optional
import aiofiles
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.responses import FileResponse as StarletteFileResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session
from app.config import get_settings
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.schemas.file import FileListItem, FileListResponse, FileResponse, FileUpdate
from app.services.disk_cache import disk_cache
from app.services.metadata_cache import metadata_cache
from app.services.download_manager import DownloadPriority, download_manager
from app.services.telegram_client import (
    get_channel_entity,
    get_or_create_storage_channel,
    get_user_client,
    stream_telegram_file,
    upload_file_as_document,
)
from app.services.thumbnail_generator import generate_thumbnails, get_thumbnail_path
from app.services.thumbnail_worker import (
    get_backfill_status,
    run_backfill_job,
    schedule_thumbnail_generation,
)
from app.services.caption_metadata import format_caption
from app.services.caption_sync import schedule_caption_sync
from app.services.audit import audit
from app.services.sse_manager import sse_manager

router = APIRouter(prefix="/files", tags=["files"])
settings = get_settings()


@router.post("/upload", response_model=FileResponse, status_code=status.HTTP_201_CREATED)
async def upload_file(
    file: UploadFile = File(...),
    folder_id: Optional[str] = Form(None, description="Optional folder ID to place file into"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Uploads a file to the user's private Telegram storage channel.
    Generates derived thumbnails immediately and preserves original in Telegram.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename cannot be empty")

    clean_folder_id = None
    if folder_id and folder_id.strip() not in ["", "root", "null", "undefined"]:
        clean_folder_id = folder_id.strip()
        folder = db.query(FolderModel).filter(
            FolderModel.id == clean_folder_id,
            FolderModel.user_id == current_user.id,
            FolderModel.deleted_at == None
        ).first()
        if not folder:
            raise HTTPException(status_code=404, detail="Target folder not found")
        if folder.is_locked:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Plaintext uploads to locked folder are strictly rejected. Client-side encryption required.",
            )

    os.makedirs(settings.TEMP_UPLOAD_DIR, exist_ok=True)
    temp_path = os.path.join(settings.TEMP_UPLOAD_DIR, f"{uuid.uuid4()}_{file.filename}")

    hasher = hashlib.sha256()
    total_size = 0

    try:
        # Buffer incoming stream to temp file while calculating SHA-256
        async with aiofiles.open(temp_path, "wb") as f_out:
            while chunk := await file.read(1024 * 1024):  # 1MB buffer chunks
                total_size += len(chunk)
                hasher.update(chunk)
                await f_out.write(chunk)

        sha256_hash = hasher.hexdigest()

        # Connect user's Telegram client
        client = await get_user_client(current_user)

        # Ensure user has a storage channel
        if not current_user.storage_channel_id:
            channel_id, access_hash = await get_or_create_storage_channel(client)
            current_user.storage_channel_id = channel_id
            current_user.storage_channel_access_hash = access_hash
            db.commit()
            db.refresh(current_user)

        channel_peer = await get_channel_entity(client, current_user)
        file_id = str(uuid.uuid4())
        user_privacy = getattr(current_user, "caption_privacy", "readable") or "readable"

        tv1_caption = format_caption(
            file_id=file_id,
            upload_group_id=file_id,
            part_index=1,
            total_parts=1,
            part_sha256=sha256_hash,
            part_size=total_size,
            total_size=total_size,
            folder_id=clean_folder_id,
            created_at_ts=int(datetime.now(timezone.utc).timestamp()),
            mime_type=file.content_type,
            file_name=file.filename,
            privacy=user_privacy,
        )

        # Upload as document to guarantee no compression
        tg_message_id = await upload_file_as_document(
            client=client,
            channel_peer=channel_peer,
            file_path=temp_path,
            file_name=file.filename,
            mime_type=file.content_type,
            caption=tv1_caption,
        )

        # Generate derived thumbnails and extract metadata synchronously from local temp buffer
        media_meta = generate_thumbnails(temp_path, file_id, file.content_type)

        # Check if this re-upload heals an existing missing, lost, or corrupted file with matching name and SHA-256
        existing_damaged = db.query(FileModel).filter(
            FileModel.user_id == current_user.id,
            FileModel.name == file.filename,
            FileModel.folder_id == clean_folder_id,
            FileModel.deleted_at == None,
            (
                (FileModel.is_lost == True)
                | (FileModel.is_missing == True)
                | (FileModel.consecutive_failures > 0)
                | (FileModel.last_check_result.in_(["missing", "media_missing", "size_mismatch", "hash_mismatch", "error"]))
            )
        ).first()

        if existing_damaged and existing_damaged.sha256 and existing_damaged.sha256.lower() == sha256_hash.lower():
            existing_damaged.tg_message_id = tg_message_id
            existing_damaged.tg_channel_id = current_user.storage_channel_id
            existing_damaged.size = total_size
            existing_damaged.is_lost = False
            existing_damaged.is_missing = False
            existing_damaged.consecutive_failures = 0
            existing_damaged.last_check_result = "ok"
            existing_damaged.last_verified_at = datetime.now(timezone.utc)
            if media_meta.get("has_thumbnail"):
                existing_damaged.has_thumbnail = True
                existing_damaged.thumbnail_status = "ready"
            db.commit()
            db.refresh(existing_damaged)
            metadata_cache.invalidate_user(current_user.id)

            await audit(
                event_type="integrity.heal",
                target_type="file",
                target_id=existing_damaged.id,
                details={"file_name": existing_damaged.name, "healed_by": "reupload"},
                user_id=current_user.id,
            )
            await sse_manager.broadcast(
                current_user.id,
                "integrity.resolved",
                {
                    "file_id": existing_damaged.id,
                    "file_name": existing_damaged.name,
                    "resolved_by": "reupload",
                    "result": "ok",
                    "checked_at": datetime.now(timezone.utc).isoformat(),
                },
            )
            return FileResponse.model_validate(existing_damaged)

        # Save metadata to DB
        new_file = FileModel(
            id=file_id,
            user_id=current_user.id,
            folder_id=clean_folder_id,
            name=file.filename,
            size=total_size,
            mime_type=file.content_type or "application/octet-stream",
            sha256=sha256_hash,
            tg_message_id=tg_message_id,
            tg_channel_id=current_user.storage_channel_id,
            is_encrypted=False,
            width=media_meta.get("width"),
            height=media_meta.get("height"),
            aspect_ratio=media_meta.get("aspect_ratio"),
            dominant_color=media_meta.get("dominant_color"),
            blurhash=media_meta.get("blurhash"),
            duration_seconds=media_meta.get("duration_seconds"),
            taken_at=media_meta.get("taken_at"),
            has_thumbnail=media_meta.get("has_thumbnail", False),
            thumbnail_status=media_meta.get("thumbnail_status", "ready"),
        )
        db.add(new_file)
        db.commit()
        db.refresh(new_file)
        metadata_cache.invalidate_user(current_user.id)

        return FileResponse.model_validate(new_file)

    finally:
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


@router.get("", response_model=FileListResponse)
async def list_files(
    folder_id: Optional[str] = Query(None, description="Filter by folder ID, 'root' for root only, or omit for all"),
    media_type: Optional[str] = Query(None, description="'media', 'photos', 'videos'"),
    cursor: Optional[str] = Query(None, description="ISO timestamp cursor for keyset pagination"),
    skip: int = 0,
    limit: int = 60,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Lists files for the current authenticated user with keyset pagination and composite indexes.
    Returns lightweight FileListItem schemas (excluding leaked internal fields).
    """
    query = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    )

    if folder_id is not None:
        if folder_id.strip() in ["root", ""]:
            query = query.filter(FileModel.folder_id == None)
        else:
            query = query.filter(FileModel.folder_id == folder_id.strip())

    if media_type == "media":
        query = query.filter(or_(FileModel.mime_type.like("image/%"), FileModel.mime_type.like("video/%")))
    elif media_type == "photos":
        query = query.filter(FileModel.mime_type.like("image/%"))
    elif media_type == "videos":
        query = query.filter(FileModel.mime_type.like("video/%"))

    total = query.count()

    # Keyset cursor pagination
    if cursor:
        try:
            cursor_dt = datetime.fromisoformat(cursor.replace("Z", "+00:00"))
            query = query.filter(FileModel.created_at < cursor_dt)
        except Exception:
            pass

    order_col = func.coalesce(FileModel.taken_at, FileModel.created_at).desc() if media_type in ["media", "photos", "videos"] else FileModel.created_at.desc()
    
    if cursor:
        files = query.order_by(order_col).limit(limit).all()
    else:
        files = query.order_by(order_col).offset(skip).limit(limit).all()

    next_cursor = files[-1].created_at.isoformat() if len(files) == limit else None
    has_more = len(files) == limit

    return FileListResponse(
        files=[FileListItem.model_validate(f) for f in files],
        total=total,
        next_cursor=next_cursor,
        has_more=has_more
    )


@router.get("/photos", response_model=FileListResponse)
async def list_photos(
    cursor: Optional[str] = Query(None, description="Cursor timestamp for keyset pagination"),
    limit: int = 60,
    media_type: Optional[str] = Query(None, description="all, photos, videos"),
    year: Optional[int] = Query(None, description="Filter by year (e.g. 2026)"),
    on_this_day: bool = Query(False, description="Filter photos taken on today's month and day in previous years"),
    q: Optional[str] = Query(None, description="Search by name"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Timeline photo & video query optimized by index on (user_id, taken_at) with 3s read-through cache."""
    cache_key = f"u:{current_user.id}:photos:{cursor}:{limit}:{media_type}:{year}:{on_this_day}:{q}"
    cached = metadata_cache.get(cache_key)
    if cached:
        return cached

    date_col = func.coalesce(FileModel.taken_at, FileModel.created_at)

    query = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    )

    if media_type == "photos":
        query = query.filter(FileModel.mime_type.like("image/%"))
    elif media_type == "videos":
        query = query.filter(FileModel.mime_type.like("video/%"))
    else:
        query = query.filter(or_(FileModel.mime_type.like("image/%"), FileModel.mime_type.like("video/%")))

    if q:
        query = query.filter(FileModel.name.ilike(f"%{q}%"))

    if year:
        query = query.filter(func.strftime("%Y", date_col) == str(year))

    if on_this_day:
        now = datetime.now(timezone.utc)
        today_md = now.strftime("%m-%d")
        current_year = now.strftime("%Y")
        query = query.filter(
            func.strftime("%m-%d", date_col) == today_md,
            func.strftime("%Y", date_col) < current_year
        )

    total = query.count()

    if cursor:
        try:
            cursor_dt = datetime.fromisoformat(cursor.replace("Z", "+00:00"))
            query = query.filter(date_col < cursor_dt)
        except Exception:
            pass

    files = query.order_by(date_col.desc()).limit(limit).all()

    last_dt = files[-1].taken_at or files[-1].created_at if files else None
    next_cursor = last_dt.isoformat() if last_dt and len(files) == limit else None

    response = FileListResponse(
        files=[FileListItem.model_validate(f) for f in files],
        total=total,
        next_cursor=next_cursor,
        has_more=len(files) == limit
    )
    metadata_cache.set(cache_key, response, ttl=3.0)
    return response


@router.get("/{file_id}/thumbnail")
async def get_file_thumbnail(
    file_id: str,
    size: str = Query("sm", description="tiny, sm, md, or preview"),
    priority: Optional[str] = Query(None, description="high, visible, 1, or 2"),
    if_none_match: Optional[str] = Header(None, alias="if-none-match"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Serves derived WebP images from local disk with ETag, 304 Not Modified,
    and immutable Cache-Control headers.
    Answering contract:
    - Never blocks on Telegram or Pillow (< 100ms response time).
    - If derived file exists: 200 FileResponse with immutable Cache-Control.
    - If requested size is md/prev but sm exists: instantly serves sm fallback while queueing md.
    - If file cannot have a thumbnail: 404 with clear message (stops frontend retry loops).
    - If not ready: immediately returns 202 with X-Thumb-Status: pending & Retry-After: 2.
    """
    etag = f'"{file_id}-{size}"'
    if if_none_match and if_none_match.strip() == etag:
        db.close()
        return Response(status_code=status.HTTP_304_NOT_MODIFIED)

    # 1. Fast-Path: Check exact size on local disk first with lightweight scalar ownership verification
    thumb_path = get_thumbnail_path(file_id, size)
    if thumb_path and os.path.exists(thumb_path):
        owner_id = db.query(FileModel.user_id).filter(
            FileModel.id == file_id,
            FileModel.deleted_at == None
        ).scalar()
        db.close()
        if owner_id != current_user.id:
            raise HTTPException(status_code=404, detail="File not found")

        return StarletteFileResponse(
            thumb_path,
            media_type="image/webp",
            headers={
                "ETag": etag,
                "Cache-Control": "private, max-age=31536000, immutable",
            }
        )

    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record or file_record.is_locked:
        db.close()
        raise HTTPException(status_code=404, detail="File not found")

    f_id = file_record.id
    f_has_thumb = file_record.has_thumbnail
    f_mime = file_record.mime_type or ""
    f_status = file_record.thumbnail_status
    f_attempts = file_record.thumbnail_attempts or 0
    f_blurhash = file_record.blurhash
    f_dominant = file_record.dominant_color
    f_tiny_uri = file_record.tiny_data_uri
    db.close()

    # 2. Check if file cannot have a thumbnail or permanently failed generation
    is_media = f_mime.startswith("image/") or f_mime.startswith("video/")
    if (f_status == "ready" and not f_has_thumb) or (f_status == "failed" and f_attempts >= 5) or (not is_media and f_status == "ready"):
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content={"detail": "No thumbnail available for this file"}
        )

    # 3. Fallback: If md or preview requested but sm exists on disk, serve sm immediately
    clean_size = size.lower().strip()
    if clean_size in ("md", "preview"):
        sm_path = get_thumbnail_path(f_id, "sm")
        if sm_path and os.path.exists(sm_path):
            asyncio.create_task(schedule_thumbnail_generation(f_id, priority=1))
            return StarletteFileResponse(
                sm_path,
                media_type="image/webp",
                headers={
                    "ETag": etag,
                    "Cache-Control": "private, max-age=31536000, immutable",
                    "X-Thumb-Fallback": "sm",
                }
            )

    # 4. Not ready: trigger background derivation immediately with Priority 1 or 2
    req_priority = 2 if priority in ("visible", "2") else 1
    asyncio.create_task(schedule_thumbnail_generation(f_id, priority=req_priority))

    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        headers={
            "X-Thumb-Status": "pending",
            "Retry-After": "2",
        },
        content={
            "status": "pending",
            "blurhash": f_blurhash,
            "dominant_color": f_dominant,
            "tiny_data_uri": f_tiny_uri,
            "retry_after_seconds": 2,
        }
    )


@router.post("/backfill-thumbnails")
async def backfill_thumbnails(
    current_user: User = Depends(get_current_user)
):
    """Triggers background backfill worker for files missing thumbnails."""
    asyncio.create_task(run_backfill_job(current_user.id))
    return {"message": "Thumbnail backfill started", "status": get_backfill_status()}


@router.get("/backfill-status")
def check_backfill_status(current_user: User = Depends(get_current_user)):
    """Returns real-time progress for thumbnail backfill worker."""
    return get_backfill_status()


@router.get("/{file_id}", response_model=FileResponse)
async def get_file_metadata(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Retrieves metadata for a specific file."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    if file_record.is_locked:
        raise HTTPException(status_code=404, detail="Thumbnails for locked files are client-side only.")

    return FileResponse.model_validate(file_record)


@router.get("/{file_id}/stream")
async def stream_file(
    file_id: str,
    request: Request,
    range: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    HTTP 206 Partial Content Range streaming.
    Checks bounded disk LRU cache first for instant repeat scrubbing.
    """
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    if file_record.is_locked:
        raise HTTPException(status_code=404, detail="Thumbnails for locked files are client-side only.")

    file_size = file_record.size

    status_code = status.HTTP_200_OK
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f'inline; filename="{file_record.name}"',
        "Content-Type": file_record.mime_type or "application/octet-stream",
    }

    offset = 0
    limit = None

    if range and range.strip().startswith("bytes="):
        range_spec = range.strip()[6:]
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

    # Extract fields and release DB session before slow streaming I/O
    f_name = file_record.name
    f_mime = file_record.mime_type or "application/octet-stream"
    f_channel_id = file_record.tg_channel_id
    f_msg_id = file_record.tg_message_id
    db.close()

    # 1. Check local bounded disk cache first (instant local seek)
    cached_path = disk_cache.get(file_id)
    if cached_path and os.path.exists(cached_path):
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

        return StreamingResponse(
            file_slice_generator(),
            status_code=status_code,
            headers=headers,
            media_type=f_mime
        )

    # 2. Fallback to Telegram MTProto Range stream
    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user, f_channel_id)

    file_stream = stream_telegram_file(
        client=client,
        channel_peer=channel_peer,
        message_id=f_msg_id,
        offset=offset,
        limit=limit,
        chunk_size=1024 * 1024  # 1MB chunk size
    )

    return StreamingResponse(
        file_stream,
        status_code=status_code,
        headers=headers,
        media_type=f_mime
    )


@router.get("/{file_id}/download")
async def download_file(
    file_id: str,
    if_none_match: Optional[str] = Header(None, alias="if-none-match"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Downloads file directly or from local disk cache with single-flight dedup.
    """
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    etag = f'"{file_record.sha256 or file_record.id}"'
    if if_none_match and if_none_match.strip() == etag:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED)

    # Extract fields and release DB session before slow streaming I/O
    f_name = file_record.name
    f_mime = file_record.mime_type or "application/octet-stream"
    f_channel_id = file_record.tg_channel_id
    f_msg_id = file_record.tg_message_id
    f_size = file_record.size
    db.close()

    # Check disk cache
    cached_path = disk_cache.get(file_id)
    if cached_path and os.path.exists(cached_path):
        return StarletteFileResponse(
            cached_path,
            media_type=f_mime,
            headers={
                "Content-Disposition": f'attachment; filename="{f_name}"',
                "ETag": etag,
                "Accept-Ranges": "bytes",
            }
        )

    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user, f_channel_id)

    file_stream = stream_telegram_file(
        client=client,
        channel_peer=channel_peer,
        message_id=f_msg_id,
        chunk_size=1024 * 1024
    )

    return StreamingResponse(
        file_stream,
        media_type=f_mime,
        headers={
            "Content-Disposition": f'attachment; filename="{f_name}"',
            "Content-Length": str(f_size),
            "ETag": etag,
            "Accept-Ranges": "bytes"
        }
    )


@router.delete("/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_file(
    file_id: str,
    delete_from_telegram: bool = Query(False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Soft deletes a file into trash. Optionally deletes message from Telegram."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    if delete_from_telegram and file_record.tg_message_id:
        try:
            client = await get_user_client(current_user)
            channel_peer = await get_channel_entity(client, current_user, file_record.tg_channel_id)
            await client.delete_messages(channel_peer, [file_record.tg_message_id])
        except Exception as e:
            # Log error but don't fail local trash operation
            import logging
            logging.getLogger(__name__).warning(f"Failed to delete telegram message for file {file_id}: {e}")

    file_name = file_record.name
    file_record.deleted_at = datetime.now(timezone.utc)
    db.commit()
    metadata_cache.invalidate_user(current_user.id)
    await schedule_caption_sync(file_id, current_user.id)
    await audit("file.trash", "file", file_id, {"name": file_name}, current_user.id)
    return None


@router.patch("/{file_id}", response_model=FileResponse)
async def update_file(
    file_id: str,
    req: FileUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Renames a file or moves it to another folder."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    if file_record.is_locked:
        raise HTTPException(status_code=404, detail="Thumbnails for locked files are client-side only.")

    old_name = file_record.name
    old_folder = file_record.folder_id
    renamed = False
    moved = False

    if req.name is not None:
        new_name = req.name.strip()
        if not new_name:
            raise HTTPException(status_code=400, detail="File name cannot be empty")
        if new_name != old_name:
            file_record.name = new_name
            renamed = True

    if req.folder_id is not None:
        target_folder = None if req.folder_id in ["", "root", "null"] else req.folder_id.strip()
        if target_folder:
            folder = db.query(FolderModel).filter(
                FolderModel.id == target_folder,
                FolderModel.user_id == current_user.id,
                FolderModel.deleted_at == None
            ).first()
            if not folder:
                raise HTTPException(status_code=404, detail="Target folder not found")
        if target_folder != old_folder:
            file_record.folder_id = target_folder
            moved = True

    file_record.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(file_record)
    metadata_cache.invalidate_user(current_user.id)

    if renamed or moved:
        await schedule_caption_sync(file_id, current_user.id)
    if renamed:
        await audit("file.rename", "file", file_id, {"old_name": old_name, "new_name": file_record.name}, current_user.id)
    if moved:
        await audit("file.move", "file", file_id, {"old_folder_id": old_folder, "new_folder_id": file_record.folder_id}, current_user.id)

    return FileResponse.model_validate(file_record)
