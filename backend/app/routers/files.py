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
from app.services.thumbnail_generator import DERIVED_ROOT, generate_thumbnails, get_thumbnail_path
from app.services.thumbnail_worker import (
    get_backfill_status,
    get_video_backfill_dry_run,
    run_backfill_job,
    schedule_thumbnail_generation,
)
from app.services.caption_metadata import format_caption
from app.services.caption_sync import schedule_caption_sync
from app.services.audit import audit
from app.services.classifier import CATEGORIES, classify
from app.services.category_backfill import (
    compute_backfill_dry_run,
    get_backfill_status as get_cat_backfill_status,
    start_backfill_task,
)
from app.services.sse_manager import sse_manager
from app.services.viewer_helpers import (
    convert_office_to_pdf,
    extract_exif_details,
    parse_http_range,
    read_zip_directory,
    srt_to_vtt,
)
from app.models.file_part import FilePart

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

        # Classify using canonical classifier + first 64 magic bytes before deleting temp_path
        magic_bytes = None
        if os.path.exists(temp_path):
            try:
                with open(temp_path, "rb") as f_head:
                    magic_bytes = f_head.read(64)
            except OSError:
                magic_bytes = None
        file_cat, file_sub = classify(
            mime=file.content_type or "application/octet-stream",
            filename=file.filename,
            telegram_attributes=media_meta,
            magic_bytes=magic_bytes,
        )

        # Save metadata to DB
        new_file = FileModel(
            id=file_id,
            user_id=current_user.id,
            folder_id=clean_folder_id,
            name=file.filename,
            size=total_size,
            mime_type=file.content_type or "application/octet-stream",
            category=file_cat,
            subtype=file_sub,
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


def _normalize_category_param(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    val = raw.strip().lower()
    mapping = {
        "photo": "photo",
        "photos": "photo",
        "image": "photo",
        "images": "photo",
        "video": "video",
        "videos": "video",
        "audio": "audio",
        "doc": "document",
        "docs": "document",
        "document": "document",
        "documents": "document",
        "archive": "archive",
        "archives": "archive",
        "other": "other",
        "media": "media",
        "all": "all",
    }
    return mapping.get(val, val)


@router.get("/category-counts")
def get_category_counts(
    folder_id: Optional[str] = Query(None, description="Optional folder ID or 'root'"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns server-side file counts grouped by canonical category."""
    query = db.query(FileModel.category, func.count(FileModel.id)).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    )
    if folder_id is not None:
        if folder_id.strip() in ["root", ""]:
            query = query.filter(FileModel.folder_id == None)
        else:
            query = query.filter(FileModel.folder_id == folder_id.strip())

    rows = query.group_by(FileModel.category).all()
    counts = {cat: 0 for cat in CATEGORIES}
    for cat_name, cnt in rows:
        key = cat_name if cat_name in counts else "other"
        counts[key] += int(cnt or 0)

    total = sum(counts.values())
    media_total = counts["photo"] + counts["video"]
    return {
        "counts": counts,
        "media_total": media_total,
        "total": total,
    }


@router.post("/categories/backfill")
def trigger_category_backfill(
    dry_run: bool = Query(False, description="When true, counts category transitions without modifying rows"),
    current_user: User = Depends(get_current_user),
):
    """Runs dry-run analysis or starts low-priority resumable category backfill for current user."""
    if dry_run:
        return compute_backfill_dry_run(current_user.id)
    return start_backfill_task(current_user.id)


@router.get("/categories/backfill/status")
def category_backfill_status(
    current_user: User = Depends(get_current_user),
):
    """Returns status of the background category backfill job for current user."""
    return get_cat_backfill_status(current_user.id)


@router.get("", response_model=FileListResponse)
async def list_files(
    folder_id: Optional[str] = Query(None, description="Filter by folder ID, 'root' for root only, or omit for all"),
    media_type: Optional[str] = Query(None, description="Legacy media filter: 'media', 'photos', 'videos'"),
    category: Optional[str] = Query(None, description="Canonical category: photo, video, audio, document, archive, other, media, all"),
    subtype: Optional[str] = Query(None, description="Canonical subtype: gif, raw, vector, video_note, screen_recording, pdf, apk, etc."),
    cursor: Optional[str] = Query(None, description="ISO timestamp cursor for keyset pagination"),
    skip: int = 0,
    limit: int = 60,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Lists files for the current authenticated user with keyset pagination and composite indexes.
    Returns lightweight FileListItem schemas including canonical category and subtype.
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

    norm_cat = _normalize_category_param(category or media_type)
    if norm_cat == "media":
        query = query.filter(FileModel.category.in_(["photo", "video"]))
    elif norm_cat and norm_cat != "all":
        query = query.filter(FileModel.category == norm_cat)

    if subtype:
        query = query.filter(FileModel.subtype == subtype.strip().lower())

    total = query.count()

    # Keyset cursor pagination
    if cursor:
        try:
            cursor_dt = datetime.fromisoformat(cursor.replace("Z", "+00:00"))
            query = query.filter(FileModel.created_at < cursor_dt)
        except Exception:
            pass

    order_col = func.coalesce(FileModel.taken_at, FileModel.created_at).desc() if norm_cat in ["media", "photo", "video"] else FileModel.created_at.desc()
    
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
    category: Optional[str] = Query(None, description="photo, video, or all"),
    media_type: Optional[str] = Query(None, description="Legacy filter: all, photo, photos, video, videos"),
    subtype: Optional[str] = Query(None, description="Optional subtype filter (gif, raw, video_note, screen_recording)"),
    favorites: bool = Query(False, description="Filter starred favorites only"),
    favourites: bool = Query(False, description="Alias for favorites"),
    year: Optional[int] = Query(None, description="Filter by year (e.g. 2026)"),
    on_this_day: bool = Query(False, description="Filter photos taken on today's month and day in previous years"),
    q: Optional[str] = Query(None, description="Search by name"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Timeline photo & video query using canonical category column and 3s read-through cache."""
    norm_cat = _normalize_category_param(category or media_type) or "all"
    fav_only = bool(favorites or favourites)
    clean_subtype = subtype.strip().lower() if subtype else None

    cache_key = (
        f"u:{current_user.id}:photos:{cursor}:{limit}:{norm_cat}:"
        f"{clean_subtype}:{fav_only}:{year}:{on_this_day}:{q}"
    )
    cached = metadata_cache.get(cache_key)
    if cached:
        return cached

    date_col = func.coalesce(FileModel.taken_at, FileModel.created_at)

    query = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    )

    if norm_cat == "photo":
        query = query.filter(FileModel.category == "photo")
    elif norm_cat == "video":
        query = query.filter(FileModel.category == "video")
    elif norm_cat in ("all", "media"):
        query = query.filter(FileModel.category.in_(["photo", "video"]))
    else:
        # Non-media categories (audio, document, archive, other) never appear in Photos area
        query = query.filter(FileModel.id == "__never_match_non_media__")

    if clean_subtype:
        query = query.filter(FileModel.subtype == clean_subtype)

    if fav_only:
        query = query.filter(FileModel.is_favorite == True)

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

    last_dt = (files[-1].taken_at or files[-1].created_at) if files else None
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
    f_name = file_record.name or ""
    f_status = file_record.thumbnail_status
    f_attempts = file_record.thumbnail_attempts or 0
    f_last_error = file_record.thumbnail_last_error
    f_blurhash = file_record.blurhash
    f_dominant = file_record.dominant_color
    f_tiny_uri = file_record.tiny_data_uri
    db.close()

    # 2. Failed or non-thumbnail-capable files MUST NOT return 404 (prevents log noise and client loops)
    is_thumb_capable = (
        f_mime.startswith("image/")
        or f_mime.startswith("video/")
        or f_mime == "application/pdf"
        or f_name.lower().endswith(".pdf")
    )
    if f_status == "failed" or (f_status == "ready" and not f_has_thumb) or (not is_thumb_capable and f_status == "ready"):
        safe_err = ((f_last_error or "Thumbnail unavailable").encode("ascii", "ignore").decode("ascii"))[:180]
        return Response(
            status_code=status.HTTP_204_NO_CONTENT,
            headers={
                "X-Thumb-Status": "failed",
                "X-Thumb-Error": safe_err,
                "Cache-Control": "no-store",
            },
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


@router.post("/{file_id}/thumbnail")
async def upload_client_thumbnail(
    file_id: str,
    thumbnail: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Accepts an on-device extracted thumbnail image (<= 512 KB JPEG/PNG/WebP),
    validates ownership, verifies & re-encodes via Pillow into tiny/sm/md/preview WebP,
    and marks the file thumbnail ready.
    """
    f_rec = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
    ).first()
    if not f_rec or f_rec.is_locked:
        raise HTTPException(status_code=404, detail="File not found")

    raw = await thumbnail.read(512 * 1024 + 1)
    if not raw or len(raw) > 512 * 1024:
        raise HTTPException(status_code=400, detail="Thumbnail image must be non-empty and <= 512 KB")

    import tempfile
    from PIL import Image

    tmp_dir = tempfile.mkdtemp(prefix=f"tv_client_thumb_{file_id}_")
    tmp_path = os.path.join(tmp_dir, "frame.jpg")
    try:
        with open(tmp_path, "wb") as out:
            out.write(raw)
        try:
            with Image.open(tmp_path) as im:
                im.verify()
        except Exception:
            raise HTTPException(status_code=400, detail="Uploaded thumbnail is not a valid image")

        meta = await asyncio.to_thread(generate_thumbnails, tmp_path, file_id, "image/jpeg")
        if meta.get("thumbnail_status") != "ready" or not meta.get("has_thumbnail"):
            raise HTTPException(status_code=400, detail=meta.get("thumbnail_last_error") or "Invalid thumbnail image")

        for k, v in meta.items():
            if hasattr(f_rec, k) and v is not None and k not in ("duration_seconds",):
                setattr(f_rec, k, v)
        f_rec.has_thumbnail = True
        f_rec.thumbnail_status = "ready"
        f_rec.thumbnail_last_error = None
        f_rec.thumbnail_next_retry_at = None
        db.commit()
        db.refresh(f_rec)

        await sse_manager.broadcast(current_user.id, "thumbnail.ready", {
            "type": "thumbnail.ready",
            "file_id": f_rec.id,
            "size": "sm",
            "sizes": ["tiny", "sm", "md", "preview"],
            "tiny_data_uri": f_rec.tiny_data_uri,
            "width": f_rec.width,
            "height": f_rec.height,
        })
        return {"status": "ready", "file_id": f_rec.id, "width": f_rec.width, "height": f_rec.height}
    finally:
        import shutil
        shutil.rmtree(tmp_dir, ignore_errors=True)


@router.post("/backfill-thumbnails")
async def backfill_thumbnails(
    dry_run: bool = Query(False),
    videos_only: bool = Query(False),
    current_user: User = Depends(get_current_user)
):
    """Triggers background backfill worker (or dry-run count) for files missing thumbnails."""
    if dry_run:
        return get_video_backfill_dry_run(current_user.id)
    asyncio.create_task(run_backfill_job(current_user.id, videos_only=videos_only))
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


def _resolve_folder_path(db: Session, user_id: int, folder_id: Optional[str]) -> str:
    if not folder_id:
        return "My Drive"
    parts = []
    seen = set()
    curr = folder_id
    while curr and curr not in seen:
        seen.add(curr)
        row = db.query(FolderModel.name, FolderModel.parent_id).filter(
            FolderModel.id == curr,
            FolderModel.user_id == user_id,
            FolderModel.deleted_at == None,
        ).first()
        if not row:
            break
        parts.append(row[0])
        curr = row[1]
    parts.reverse()
    return "My Drive / " + " / ".join(parts) if parts else "My Drive"


async def _ensure_file_cached_for_read(
    file_id: str,
    f_channel_id: int,
    f_msg_id: int,
    f_name: str,
    current_user: User,
) -> Optional[str]:
    cached = disk_cache.get(file_id)
    if cached and os.path.exists(cached):
        return cached
    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user, f_channel_id)
    import tempfile
    import shutil
    temp_dir = tempfile.mkdtemp(prefix=f"tv_view_{file_id}_")
    try:
        dest = os.path.join(temp_dir, os.path.basename(f_name) or f"{file_id}.bin")
        dl_stream = stream_telegram_file(
            client=client,
            channel_peer=channel_peer,
            message_id=f_msg_id,
            offset=0,
            limit=None,
            chunk_size=1024 * 1024,
        )
        async with aiofiles.open(dest, "wb") as out:
            async for chunk in dl_stream:
                await out.write(chunk)
        return disk_cache.put(file_id, dest)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


async def _stream_ranged_file_response(
    file_id: str,
    file_size: int,
    f_name: str,
    f_mime: str,
    f_channel_id: int,
    f_msg_id: int,
    range_header: Optional[str],
    disposition: str,
    current_user: User,
    extra_headers: Optional[dict] = None,
):
    start, end, is_unsatisfiable = parse_http_range(range_header, file_size)
    if is_unsatisfiable:
        return Response(
            status_code=status.HTTP_416_RANGE_NOT_SATISFIABLE,
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    status_code = status.HTTP_200_OK
    offset = 0
    limit = None
    headers = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f'{disposition}; filename="{f_name}"',
        "Content-Type": f_mime,
    }
    if extra_headers:
        headers.update(extra_headers)

    if start is not None and end is not None:
        offset = start
        limit = (end - start) + 1
        status_code = status.HTTP_206_PARTIAL_CONTENT
        headers["Content-Range"] = f"bytes {start}-{end}/{file_size}"
        headers["Content-Length"] = str(limit)
    else:
        headers["Content-Length"] = str(file_size)

    cached_path = disk_cache.get(file_id)
    if cached_path and os.path.exists(cached_path):
        if status_code == status.HTTP_200_OK and disposition == "attachment":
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

        return StreamingResponse(
            file_slice_generator(),
            status_code=status_code,
            headers=headers,
            media_type=f_mime,
        )

    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user, f_channel_id)
    file_stream = stream_telegram_file(
        client=client,
        channel_peer=channel_peer,
        message_id=f_msg_id,
        offset=offset,
        limit=limit,
        chunk_size=1024 * 1024,
    )
    return StreamingResponse(
        file_stream,
        status_code=status_code,
        headers=headers,
        media_type=f_mime,
    )


@router.get("/{file_id}/media-info")
async def get_file_media_info(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns enriched technical & EXIF metadata for the in-app info sheets."""
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
    ).first()
    if not f or f.is_locked:
        raise HTTPException(status_code=404, detail="File not found")

    folder_path = _resolve_folder_path(db, current_user.id, f.folder_id)
    parts_count = db.query(func.count(FilePart.id)).filter(FilePart.file_id == f.id).scalar() or 1
    payload = {
        "id": f.id,
        "name": f.name,
        "size": f.size,
        "mime_type": f.mime_type,
        "category": f.category,
        "subtype": f.subtype,
        "width": f.width,
        "height": f.height,
        "duration_seconds": f.duration_seconds,
        "taken_at": f.taken_at.isoformat() if f.taken_at else None,
        "created_at": f.created_at.isoformat() if f.created_at else None,
        "updated_at": f.updated_at.isoformat() if f.updated_at else None,
        "folder_path": folder_path,
        "parts_count": int(parts_count),
        "source": f.source or "uploaded",
        "sha256": f.sha256,
        "is_missing": bool(f.is_missing),
        "is_lost": bool(f.is_lost),
        "description": f.description,
    }
    f_id = f.id
    f_cat = f.category
    db.close()

    if f_cat == "photo":
        cached_path = disk_cache.get(f_id)
        if cached_path and os.path.exists(cached_path):
            exif_info = extract_exif_details(cached_path)
            payload.update({k: v for k, v in exif_info.items() if v is not None})
    return payload


@router.get("/{file_id}/subtitles")
async def list_video_subtitles(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Finds sidecar .srt and .vtt files in the same folder as the video."""
    video = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    ).first()
    if not video:
        raise HTTPException(status_code=404, detail="File not found")

    stem = os.path.splitext(video.name or "")[0].lower()
    siblings = (
        db.query(FileModel)
        .filter(
            FileModel.user_id == current_user.id,
            FileModel.folder_id == video.folder_id,
            FileModel.deleted_at == None,
            FileModel.is_locked == False,
            FileModel.id != video.id,
            or_(FileModel.name.ilike("%.srt"), FileModel.name.ilike("%.vtt")),
        )
        .all()
    )

    tracks = []
    for sub in siblings:
        sname = (sub.name or "").strip()
        lower = sname.lower()
        sub_stem = os.path.splitext(lower)[0]
        matches_stem = bool(stem and (sub_stem == stem or sub_stem.startswith(stem + ".")))
        parts = sname.rsplit(".", 2)
        lang = parts[1].lower() if len(parts) == 3 and len(parts[1]) <= 5 else "en"
        tracks.append({
            "id": sub.id,
            "name": sname,
            "lang": lang,
            "format": "vtt" if lower.endswith(".vtt") else "srt",
            "matched_name": matches_stem,
            "url": f"/api/files/{sub.id}/subtitle-vtt",
        })
    tracks.sort(key=lambda t: (not t["matched_name"], t["name"].lower()))
    return {"tracks": tracks}


@router.get("/{file_id}/subtitle-vtt")
async def get_subtitle_as_vtt(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Serves a sidecar .vtt or converts .srt to WebVTT."""
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="Subtitle file not found")
    if f.size > 10 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Subtitle file exceeds 10 MB limit")

    f_id = f.id
    f_name = f.name
    f_ch = f.tg_channel_id
    f_msg = f.tg_message_id
    db.close()

    local_path = await _ensure_file_cached_for_read(f_id, f_ch, f_msg, f_name, current_user)
    if not local_path or not os.path.exists(local_path):
        raise HTTPException(status_code=404, detail="Subtitle content unavailable")

    async with aiofiles.open(local_path, "r", encoding="utf-8", errors="replace") as sf:
        raw_text = await sf.read()
    vtt_text = raw_text if (f_name or "").lower().endswith(".vtt") else srt_to_vtt(raw_text)
    return Response(content=vtt_text, media_type="text/vtt; charset=utf-8")


@router.get("/{file_id}/archive-contents")
async def get_archive_contents(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Reads central directory entries from a ZIP archive read-only."""
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="Archive not found")
    lower_name = (f.name or "").lower()
    if not (lower_name.endswith(".zip") or "zip" in (f.mime_type or "").lower()):
        raise HTTPException(status_code=400, detail="Archive listing is only supported for ZIP files")
    if f.size > 150 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Archive is larger than 150 MB inline inspection limit")

    f_id = f.id
    f_name = f.name
    f_ch = f.tg_channel_id
    f_msg = f.tg_message_id
    db.close()

    local_path = await _ensure_file_cached_for_read(f_id, f_ch, f_msg, f_name, current_user)
    if not local_path or not os.path.exists(local_path):
        raise HTTPException(status_code=404, detail="Archive file unavailable")

    try:
        return read_zip_directory(local_path)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid or corrupt ZIP archive: {exc}")


@router.get("/{file_id}/office-preview")
async def get_office_preview_status_or_pdf(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns optional LibreOffice-converted PDF status/preview if enabled."""
    if not getattr(settings, "ENABLE_OFFICE_PREVIEW", False):
        return {"available": False, "reason": "Office preview conversion is disabled on this server"}

    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="File not found")
    if f.size > 25 * 1024 * 1024:
        return {"available": False, "reason": "File exceeds 25 MB office conversion limit"}

    from app.services.thumbnail_generator import DERIVED_ROOT
    derived_dir = os.path.join(DERIVED_ROOT, f.id)
    cached_pdf = os.path.join(derived_dir, f"{os.path.splitext(f.name or 'doc')[0]}.pdf")
    f_id = f.id
    f_name = f.name
    f_ch = f.tg_channel_id
    f_msg = f.tg_message_id
    db.close()

    if not os.path.exists(cached_pdf):
        local_path = await _ensure_file_cached_for_read(f_id, f_ch, f_msg, f_name, current_user)
        if not local_path:
            return {"available": False, "reason": "Unable to download document"}
        ok, out_pdf, err = await asyncio.to_thread(convert_office_to_pdf, local_path, derived_dir)
        if not ok or not out_pdf:
            return {"available": False, "reason": err or "Conversion unavailable"}
        cached_pdf = out_pdf

    return StarletteFileResponse(
        cached_pdf,
        media_type="application/pdf",
        headers={"X-Converted-Preview": "true"},
    )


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

    f_size = file_record.size
    f_name = file_record.name
    f_mime = file_record.mime_type or "application/octet-stream"
    f_channel_id = file_record.tg_channel_id
    f_msg_id = file_record.tg_message_id
    db.close()

    return await _stream_ranged_file_response(
        file_id=file_id,
        file_size=f_size,
        f_name=f_name,
        f_mime=f_mime,
        f_channel_id=f_channel_id,
        f_msg_id=f_msg_id,
        range_header=range,
        disposition="inline",
        current_user=current_user,
    )


@router.get("/{file_id}/download")
async def download_file(
    file_id: str,
    range: Optional[str] = Header(None),
    if_none_match: Optional[str] = Header(None, alias="if-none-match"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Downloads file directly or serves HTTP 206 Range slices from cache or Telegram.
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

    etag = f'"{file_record.sha256 or file_record.id}"'
    if not range and if_none_match and if_none_match.strip() == etag:
        db.close()
        return Response(status_code=status.HTTP_304_NOT_MODIFIED)

    f_name = file_record.name
    f_mime = file_record.mime_type or "application/octet-stream"
    f_channel_id = file_record.tg_channel_id
    f_msg_id = file_record.tg_message_id
    f_size = file_record.size
    db.close()

    return await _stream_ranged_file_response(
        file_id=file_id,
        file_size=f_size,
        f_name=f_name,
        f_mime=f_mime,
        f_channel_id=f_channel_id,
        f_msg_id=f_msg_id,
        range_header=range,
        disposition="attachment",
        current_user=current_user,
        extra_headers={"ETag": etag},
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
