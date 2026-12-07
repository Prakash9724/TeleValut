import asyncio
import json
import logging
import math
import os
import shutil
import uuid
from datetime import datetime, timezone
from typing import Dict, Optional, Set
import aiofiles
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from telethon.errors import FloodWaitError

from app.config import get_settings
from app.database import get_db, SessionLocal
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.upload_job import UploadJob as UploadJobModel
from app.models.user import User
from app.schemas.file import FileResponse
from app.schemas.upload import (
    CheckDuplicateRequest,
    CheckDuplicateResponse,
    UploadChunkResponse,
    UploadInitRequest,
    UploadInitResponse,
    UploadStatusResponse,
)
from app.services.chunker import (
    calculate_parts_count,
    create_file_part,
    get_max_part_size,
)
from app.services.caption_metadata import format_caption
from app.services.telegram_client import (
    get_channel_entity,
    get_or_create_storage_channel,
    get_user_client,
    get_user_upload_lock,
    resolve_channel_peer,
    upload_file_as_document,
)
from app.services.sse_manager import sse_manager
from app.services.audit import audit
from app.services.classifier import classify

logger = logging.getLogger("televault.uploads")
router = APIRouter(prefix="/uploads", tags=["uploads"])
settings = get_settings()


# In-memory tracking of active uploads
# upload_id -> dict(file_name, total_size, mime_type, sha256, folder_id, received_bytes, temp_file_path, total_parts, current_part, stage, status)
_active_uploads: Dict[str, dict] = {}


@router.post("/check-duplicate", response_model=CheckDuplicateResponse)
async def check_duplicate(
    req: CheckDuplicateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Pre-flight check: Verifies if a file with the given SHA-256 already exists in user's vault.
    """
    existing = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.sha256 == req.sha256,
        FileModel.deleted_at == None,
    ).first()

    if existing:
        return CheckDuplicateResponse(exists=True, file=FileResponse.model_validate(existing))
    return CheckDuplicateResponse(exists=False, file=None)


@router.post("/init", response_model=UploadInitResponse)
async def init_upload(
    req: UploadInitRequest,
    x_tv_encrypted: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Initializes a resumable upload job. Allocates server-side buffer and parts calculation.
    Enforces that uploads to locked folders MUST be encrypted with X-TV-Encrypted: v1.
    """
    # Validate target folder if provided
    clean_folder_id = None
    target_is_locked = bool(req.is_locked)
    vault_id = req.vault_id

    if req.folder_id and req.folder_id.strip() not in ["", "root", "null", "undefined"]:
        clean_folder_id = req.folder_id.strip()
        folder = db.query(FolderModel).filter(
            FolderModel.id == clean_folder_id,
            FolderModel.user_id == current_user.id,
            FolderModel.deleted_at == None,
        ).first()
        if not folder:
            raise HTTPException(status_code=404, detail="Target folder not found")
        if folder.is_locked:
            target_is_locked = True
            vault_id = folder.vault_id or vault_id

    # Strict guard: REJECT plaintext writes to locked folders
    if target_is_locked:
        if not x_tv_encrypted or "v1" not in x_tv_encrypted.lower():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Plaintext uploads to locked folder are strictly rejected. Header X-TV-Encrypted: v1 required.",
            )
        if not req.encrypted_meta:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Encrypted metadata blob is required for locked file uploads.",
            )

    upload_id = str(uuid.uuid4())
    upload_dir = os.path.join(settings.TEMP_UPLOAD_DIR, upload_id)
    os.makedirs(upload_dir, exist_ok=True)
    temp_file_path = os.path.join(upload_dir, "data.bin")

    is_premium = getattr(current_user, "is_premium", False) or False
    max_part_size = get_max_part_size(is_premium)
    total_parts = calculate_parts_count(req.total_size, is_premium)

    # 8 MB client chunk size for high throughput within Cloudflare limits
    chunk_size = 8 * 1024 * 1024

    # Save job in DB
    job = UploadJobModel(
        id=upload_id,
        user_id=current_user.id,
        file_name=req.file_name,
        total_size=req.total_size,
        status="uploading_server",
        progress=0.0,
    )
    db.add(job)
    db.commit()

    _active_uploads[upload_id] = {
        "user_id": current_user.id,
        "file_name": req.file_name,
        "total_size": req.total_size,
        "mime_type": req.mime_type or "application/octet-stream",
        "sha256": req.sha256,
        "folder_id": clean_folder_id,
        "received_bytes": 0,
        "temp_file_path": temp_file_path,
        "upload_dir": upload_dir,
        "total_parts": total_parts,
        "current_part": 1,
        "stage": "sending",
        "status": "uploading_server",
        "is_locked": target_is_locked,
        "vault_id": vault_id,
        "encrypted_meta": req.encrypted_meta,
        "opaque_name": req.opaque_name or f"locked-{upload_id}.bin",
    }

    # Broadcast init stage event via global SSE
    await sse_manager.broadcast(current_user.id, "upload.stage", {
        "upload_id": upload_id,
        "stage": "sending",
        "file_name": req.file_name,
    })

    return UploadInitResponse(
        upload_id=upload_id,
        chunk_size=chunk_size,
        max_part_size=max_part_size,
        total_parts=total_parts,
        is_premium=is_premium,
        received_bytes=0,
    )


@router.post("/{upload_id}/chunk", response_model=UploadChunkResponse)
async def upload_chunk(
    upload_id: str,
    chunk_index: int = Form(...),
    byte_offset: int = Form(...),
    chunk_data: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Receives and writes a slice of the file to the server buffer.
    Updates progress and notifies connected clients via SSE.
    """
    info = _active_uploads.get(upload_id)
    if not info or info["user_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="Upload session not found")

    content = await chunk_data.read()
    chunk_len = len(content)

    # Validate TVL1 magic header on first chunk of locked uploads
    if info.get("is_locked") and (chunk_index == 0 or byte_offset == 0):
        if chunk_len < 4 or content[:4] != b"TVL1":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid encrypted file format. Magic TVL1 header is missing.",
            )

    temp_path = info["temp_file_path"]
    async with aiofiles.open(temp_path, "r+b" if os.path.exists(temp_path) else "wb") as f:
        await f.seek(byte_offset)
        await f.write(content)

    info["received_bytes"] = max(info["received_bytes"], byte_offset + chunk_len)
    total_size = info["total_size"]

    # Broadcast progress event
    await sse_manager.broadcast(current_user.id, "upload.progress", {
        "upload_id": upload_id,
        "stage": "sending",
        "server_bytes": info["received_bytes"],
        "telegram_bytes": 0,
        "total_bytes": total_size,
        "current_part": 1,
        "total_parts": info["total_parts"],
    })

    progress = min(1.0, info["received_bytes"] / total_size) if total_size > 0 else 1.0
    return UploadChunkResponse(
        upload_id=upload_id,
        received_bytes=info["received_bytes"],
        total_size=total_size,
        progress=progress,
        done=info["received_bytes"] >= total_size,
    )


@router.post("/{upload_id}/complete", response_model=FileResponse)
async def complete_upload(
    upload_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Finalizes the server-side file and uploads it to Telegram as document.
    Handles single-part uploads and multi-part chunking for files > 1.5 GB.

    After Telegram confirms + DB commit, returns IMMEDIATELY and fires
    thumbnail generation as a background task.
    """
    info = _active_uploads.get(upload_id)
    if not info or info["user_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="Upload session not found")

    temp_path = info["temp_file_path"]
    if not os.path.exists(temp_path):
        raise HTTPException(status_code=400, detail="Uploaded file buffer not found on server")

    # Transition stage to "saving"
    info["stage"] = "saving"
    info["status"] = "saving_telegram"

    await sse_manager.broadcast(current_user.id, "upload.stage", {
        "upload_id": upload_id,
        "stage": "saving",
        "file_name": info["file_name"],
    })

    user_id = current_user.id
    user_is_premium = getattr(current_user, "is_premium", False)
    user_privacy = getattr(current_user, "caption_privacy", "readable") or "readable"
    storage_channel_id = current_user.storage_channel_id
    storage_channel_access_hash = current_user.storage_channel_access_hash

    client = await get_user_client(current_user)
    if not storage_channel_id:
        channel_id, access_hash = await get_or_create_storage_channel(client)
        current_user.storage_channel_id = channel_id
        current_user.storage_channel_access_hash = access_hash
        storage_channel_id = channel_id
        storage_channel_access_hash = access_hash
        db.commit()

    # Release DB connection BEFORE slow Telegram network I/O (Rule 1)
    db.close()

    channel_peer = await resolve_channel_peer(client, storage_channel_id, storage_channel_access_hash)
    total_parts = info["total_parts"]
    total_size = info["total_size"]

    file_record_id = str(uuid.uuid4())
    first_msg_id = None
    parts_created = []

    try:
        # Serialize concurrent Telegram send_file calls per user so MTProto doesn't drop/collide
        async with get_user_upload_lock(user_id):
            if total_parts > 1:
                # Multi-part chunked upload (> 1.5 GB)
                max_part_size = get_max_part_size(user_is_premium)

                for part_idx in range(total_parts):
                    info["current_part"] = part_idx + 1
                    part_offset = part_idx * max_part_size
                    part_len = min(max_part_size, total_size - part_offset)
                    part_path = os.path.join(info["upload_dir"], f"part_{part_idx}.bin")

                    # Carve out part slice
                    actual_len, part_hash = create_file_part(
                        temp_path, part_idx, part_offset, part_len, part_path
                    )

                    # Progress callback for this part
                    async def _part_progress(cur, tot, _pidx=part_idx):
                        await sse_manager.broadcast(user_id, "upload.progress", {
                            "upload_id": upload_id,
                            "stage": "saving",
                            "server_bytes": info["received_bytes"],
                            "telegram_bytes": cur,
                            "total_bytes": tot,
                            "current_part": _pidx + 1,
                            "total_parts": total_parts,
                        })

                    part_caption = format_caption(
                        file_id=file_record_id,
                        upload_group_id=file_record_id,
                        part_index=part_idx + 1,
                        total_parts=total_parts,
                        part_sha256=part_hash,
                        part_size=actual_len,
                        total_size=total_size,
                        folder_id=info["folder_id"],
                        created_at_ts=int(datetime.now(timezone.utc).timestamp()),
                        mime_type="application/octet-stream",
                        file_name=info["file_name"],
                        privacy=user_privacy,
                    )
                    msg_id = await upload_file_as_document(
                        client,
                        channel_peer,
                        part_path,
                        info["file_name"],
                        mime_type="application/octet-stream",
                        progress_callback=_part_progress,
                        caption=part_caption,
                    )

                    if first_msg_id is None:
                        first_msg_id = msg_id

                    parts_created.append(FilePartModel(
                        id=str(uuid.uuid4()),
                        file_id=file_record_id,
                        part_index=part_idx,
                        tg_message_id=msg_id,
                        part_size=actual_len,
                        part_sha256=part_hash,
                    ))

                    # Clean up temporary part slice
                    if os.path.exists(part_path):
                        os.remove(part_path)

            else:
                # Single-part upload (<= 1.5 GB)
                async def _single_progress(cur, tot):
                    await sse_manager.broadcast(user_id, "upload.progress", {
                        "upload_id": upload_id,
                        "stage": "saving",
                        "server_bytes": info["received_bytes"],
                        "telegram_bytes": cur,
                        "total_bytes": tot,
                        "current_part": 1,
                        "total_parts": 1,
                    })

                is_locked_file = info.get("is_locked", False)
                caption_name = info.get("opaque_name") if is_locked_file else info["file_name"]
                caption_mime = "application/octet-stream" if is_locked_file else info["mime_type"]
                tv1_caption = format_caption(
                    file_id=file_record_id,
                    upload_group_id=file_record_id,
                    part_index=1,
                    total_parts=1,
                    part_sha256=info["sha256"] or "",
                    part_size=info["total_size"],
                    total_size=info["total_size"],
                    folder_id=info["folder_id"],
                    created_at_ts=int(datetime.now(timezone.utc).timestamp()),
                    mime_type=caption_mime,
                    file_name=caption_name,
                    privacy=user_privacy,
                    is_locked=is_locked_file,
                    encrypted_meta=info.get("encrypted_meta"),
                )

                first_msg_id = await upload_file_as_document(
                    client,
                    channel_peer,
                    temp_path,
                    caption_name,
                    mime_type=caption_mime,
                    progress_callback=_single_progress,
                    caption=tv1_caption,
                )

        # -------------------------------------------------------------------
        # Short DB transaction after Telegram upload completes (Rule 1)
        # -------------------------------------------------------------------
        is_locked_file = info.get("is_locked", False)
        opaque_name = info.get("opaque_name") or f"locked-{file_record_id}.bin"
        file_name_db = opaque_name if is_locked_file else info["file_name"]
        file_mime_db = "application/octet-stream" if is_locked_file else info["mime_type"]

        magic_bytes = None
        if not is_locked_file and os.path.exists(temp_path):
            try:
                with open(temp_path, "rb") as fh:
                    magic_bytes = fh.read(64)
            except OSError:
                magic_bytes = None

        if is_locked_file:
            file_cat, file_sub = "other", "other"
        else:
            file_cat, file_sub = classify(
                mime=file_mime_db,
                filename=file_name_db,
                magic_bytes=magic_bytes,
            )

        healed_resp = None
        new_file_resp = None

        with SessionLocal() as write_db:
            existing_damaged = write_db.query(FileModel).filter(
                FileModel.user_id == user_id,
                FileModel.name == info["file_name"],
                FileModel.folder_id == info["folder_id"],
                FileModel.deleted_at == None,
                (
                    (FileModel.is_lost == True)
                    | (FileModel.is_missing == True)
                    | (FileModel.consecutive_failures > 0)
                    | (FileModel.last_check_result.in_(["missing", "media_missing", "size_mismatch", "hash_mismatch", "error"]))
                )
            ).first()

            if existing_damaged and existing_damaged.sha256 and existing_damaged.sha256.lower() == (info["sha256"] or "").lower():
                existing_damaged.tg_message_id = first_msg_id
                existing_damaged.tg_channel_id = storage_channel_id
                existing_damaged.size = info["total_size"]
                existing_damaged.is_lost = False
                existing_damaged.is_missing = False
                existing_damaged.consecutive_failures = 0
                existing_damaged.last_check_result = "ok"
                existing_damaged.last_verified_at = datetime.now(timezone.utc)
                for p in parts_created:
                    p.file_id = existing_damaged.id
                    write_db.add(p)

                job = write_db.query(UploadJobModel).filter(UploadJobModel.id == upload_id).first()
                if job:
                    job.status = "done"
                    job.progress = 1.0
                    job.file_id = existing_damaged.id
                write_db.commit()
                write_db.refresh(existing_damaged)
                healed_resp = FileResponse.model_validate(existing_damaged)
            else:
                for p in parts_created:
                    write_db.add(p)

                new_file = FileModel(
                    id=file_record_id,
                    user_id=user_id,
                    folder_id=info["folder_id"],
                    name=file_name_db,
                    size=info["total_size"],
                    mime_type=file_mime_db,
                    category=file_cat,
                    subtype=file_sub,
                    sha256=info["sha256"],
                    tg_message_id=first_msg_id,
                    tg_channel_id=storage_channel_id,
                    is_encrypted=is_locked_file,
                    is_locked=is_locked_file,
                    vault_id=info.get("vault_id"),
                    encrypted_meta=info.get("encrypted_meta"),
                    opaque_name=opaque_name if is_locked_file else None,
                    ciphertext_hash=info["sha256"] if is_locked_file else None,
                    has_thumbnail=False,
                    thumbnail_status="none" if is_locked_file else "pending",
                    created_at=datetime.now(timezone.utc),
                )
                write_db.add(new_file)

                job = write_db.query(UploadJobModel).filter(UploadJobModel.id == upload_id).first()
                if job:
                    job.status = "done"
                    job.progress = 1.0
                    job.file_id = file_record_id
                write_db.commit()
                write_db.refresh(new_file)
                new_file_resp = FileResponse.model_validate(new_file)

        if healed_resp is not None:
            await audit(
                event_type="integrity.heal",
                target_type="file",
                target_id=healed_resp.id,
                details={"file_name": healed_resp.name, "healed_by": "reupload"},
                user_id=user_id,
            )
            await sse_manager.broadcast(
                user_id,
                "integrity.resolved",
                {
                    "file_id": healed_resp.id,
                    "file_name": healed_resp.name,
                    "resolved_by": "reupload",
                    "result": "ok",
                    "checked_at": datetime.now(timezone.utc).isoformat(),
                },
            )
            await sse_manager.broadcast(user_id, "upload.done", {
                "upload_id": upload_id,
                "file": healed_resp.model_dump(mode="json"),
            })
            _active_uploads.pop(upload_id, None)
            shutil.rmtree(info.get("upload_dir", ""), ignore_errors=True)
            return healed_resp

        # Broadcast upload.done IMMEDIATELY after DB commit
        file_resp = new_file_resp
        await sse_manager.broadcast(user_id, "upload.done", {
            "upload_id": upload_id,
            "file": file_resp.model_dump(mode="json"),
        })

        # -------------------------------------------------------------------
        # Fire off thumbnail + metadata generation as a BACKGROUND TASK
        # Server NEVER generates thumbnails for locked items
        # -------------------------------------------------------------------
        if is_locked_file:
            _active_uploads.pop(upload_id, None)
            try:
                shutil.rmtree(info["upload_dir"], ignore_errors=True)
            except Exception:
                pass
            return file_resp
        _bg_user_id = user_id
        _bg_file_id = file_record_id
        _bg_mime = info["mime_type"]
        _bg_temp_path = temp_path
        _bg_upload_dir = info["upload_dir"]

        async def _post_upload_background():
            """Run thumbnail/metadata extraction AFTER response is sent."""
            try:
                from app.services.thumbnail_generator import generate_thumbnails
                meta = await asyncio.to_thread(
                    generate_thumbnails, _bg_temp_path, _bg_file_id, _bg_mime
                )

                # Phase C: Short DB write to update metadata
                with SessionLocal() as bg_db:
                    f = bg_db.query(FileModel).filter(FileModel.id == _bg_file_id).first()
                    if f:
                        if meta.get("thumbnail_status") == "failed":
                            f.thumbnail_status = "failed"
                            f.has_thumbnail = False
                            f.thumbnail_last_error = (meta.get("thumbnail_last_error") or "Thumbnail generation failed")[:500]
                            f.thumbnail_attempts = (f.thumbnail_attempts or 0) + 1
                            if meta.get("duration_seconds") is not None:
                                f.duration_seconds = meta.get("duration_seconds")
                        else:
                            for k, v in meta.items():
                                if hasattr(f, k) and v is not None:
                                    setattr(f, k, v)
                            f.thumbnail_status = meta.get("thumbnail_status", "ready")
                            f.has_thumbnail = meta.get("has_thumbnail", True)
                            f.thumbnail_last_error = None
                        bg_db.commit()

                # Build tiny_data_uri for the thumbnail.ready event
                tiny_data_uri = meta.get("tiny_data_uri")
                sizes_ready = []
                if meta.get("has_thumbnail"):
                    sizes_ready = ["tiny", "sm", "md"]

                await sse_manager.broadcast(_bg_user_id, "thumbnail.ready", {
                    "file_id": _bg_file_id,
                    "sizes": sizes_ready,
                    "tiny_data_uri": tiny_data_uri,
                })
            except Exception as bg_err:
                logger.error(f"Background thumbnail generation failed for {_bg_file_id}: {bg_err}")
            finally:
                # Clean up temp upload directory
                shutil.rmtree(_bg_upload_dir, ignore_errors=True)

        asyncio.create_task(_post_upload_background())

        # Remove from active tracking immediately (upload is done from user's perspective)
        _active_uploads.pop(upload_id, None)

        return file_resp

    except FloodWaitError as fwe:
        logger.error(f"Telegram FloodWaitError during upload: {fwe.seconds} seconds")
        await sse_manager.broadcast(user_id, "upload.failed", {
            "upload_id": upload_id,
            "error": f"Telegram rate limit reached. Auto-resuming in {fwe.seconds}s.",
            "wait_seconds": fwe.seconds,
        })
        raise HTTPException(
            status_code=429,
            detail=f"Telegram flood wait: please wait {fwe.seconds} seconds",
        )

    except Exception as e:
        logger.error(f"Error finalizing upload to Telegram: {e}")
        await sse_manager.broadcast(user_id, "upload.failed", {
            "upload_id": upload_id,
            "error": str(e),
        })
        raise HTTPException(status_code=500, detail=f"Failed to upload to Telegram: {str(e)}")

    finally:
        # On error paths, clean up. On success, the background task handles cleanup.
        if upload_id in _active_uploads:
            info = _active_uploads.pop(upload_id, None)
            if info:
                shutil.rmtree(info.get("upload_dir", ""), ignore_errors=True)


@router.delete("/{upload_id}")
async def cancel_upload(
    upload_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Cancels an active upload and cleans up temporary files.
    """
    info = _active_uploads.pop(upload_id, None)
    if info:
        shutil.rmtree(info.get("upload_dir", ""), ignore_errors=True)

    job = db.query(UploadJobModel).filter(
        UploadJobModel.id == upload_id,
        UploadJobModel.user_id == current_user.id,
    ).first()
    if job:
        job.status = "failed"
        job.error = "Canceled by user"
        db.commit()

    await sse_manager.broadcast(current_user.id, "upload.failed", {
        "upload_id": upload_id,
        "error": "Canceled by user",
    })
    return {"success": True, "message": "Upload canceled"}
