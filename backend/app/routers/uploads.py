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
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session
from telethon.errors import FloodWaitError

from app.config import get_settings
from app.database import get_db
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
from app.services.telegram_client import (
    get_channel_entity,
    get_or_create_storage_channel,
    get_user_client,
    upload_file_as_document,
)

logger = logging.getLogger("televault.uploads")
router = APIRouter(prefix="/uploads", tags=["uploads"])
settings = get_settings()


# --- SSE Event Broadcaster ---
class SSEManager:
    def __init__(self):
        self._user_listeners: Dict[int, Set[asyncio.Queue]] = {}

    def subscribe(self, user_id: int) -> asyncio.Queue:
        if user_id not in self._user_listeners:
            self._user_listeners[user_id] = set()
        q = asyncio.Queue(maxsize=200)
        self._user_listeners[user_id].add(q)
        return q

    def unsubscribe(self, user_id: int, q: asyncio.Queue):
        if user_id in self._user_listeners:
            self._user_listeners[user_id].discard(q)
            if not self._user_listeners[user_id]:
                del self._user_listeners[user_id]

    async def broadcast(self, user_id: int, event_data: dict):
        if user_id in self._user_listeners:
            for q in list(self._user_listeners[user_id]):
                try:
                    q.put_nowait(event_data)
                except asyncio.QueueFull:
                    pass


sse_manager = SSEManager()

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
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Initializes a resumable upload job. Allocates server-side buffer and parts calculation.
    """
    # Validate target folder if provided
    clean_folder_id = None
    if req.folder_id and req.folder_id.strip() not in ["", "root", "null", "undefined"]:
        clean_folder_id = req.folder_id.strip()
        folder = db.query(FolderModel).filter(
            FolderModel.id == clean_folder_id,
            FolderModel.user_id == current_user.id,
            FolderModel.deleted_at == None,
        ).first()
        if not folder:
            raise HTTPException(status_code=404, detail="Target folder not found")

    upload_id = str(uuid.uuid4())
    upload_dir = os.path.join(settings.TEMP_UPLOAD_DIR, upload_id)
    os.makedirs(upload_dir, exist_ok=True)
    temp_file_path = os.path.join(upload_dir, "data.bin")

    is_premium = getattr(current_user, "is_premium", False) or False
    max_part_size = get_max_part_size(is_premium)
    total_parts = calculate_parts_count(req.total_size, is_premium)

    # 2 MB client chunk size for smooth progress & memory efficiency
    chunk_size = 2 * 1024 * 1024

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
        "stage": "Sending to server",
        "status": "uploading_server",
    }

    # Broadcast init event via SSE
    await sse_manager.broadcast(current_user.id, {
        "type": "init",
        "upload_id": upload_id,
        "file_name": req.file_name,
        "total_size": req.total_size,
        "total_parts": total_parts,
        "stage": "Sending to server",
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

    temp_path = info["temp_file_path"]
    async with aiofiles.open(temp_path, "r+b" if os.path.exists(temp_path) else "wb") as f:
        await f.seek(byte_offset)
        await f.write(content)

    info["received_bytes"] = max(info["received_bytes"], byte_offset + chunk_len)
    total_size = info["total_size"]
    progress = min(1.0, info["received_bytes"] / total_size) if total_size > 0 else 1.0

    # Broadcast progress event
    await sse_manager.broadcast(current_user.id, {
        "type": "progress",
        "upload_id": upload_id,
        "file_name": info["file_name"],
        "stage": "Sending to server",
        "progress": progress,
        "received_bytes": info["received_bytes"],
        "total_size": total_size,
        "current_part": 1,
        "total_parts": info["total_parts"],
    })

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
    """
    info = _active_uploads.get(upload_id)
    if not info or info["user_id"] != current_user.id:
        raise HTTPException(status_code=404, detail="Upload session not found")

    temp_path = info["temp_file_path"]
    if not os.path.exists(temp_path):
        raise HTTPException(status_code=400, detail="Uploaded file buffer not found on server")

    # Transition stage to "Saving to Telegram"
    info["stage"] = "Saving to Telegram"
    info["status"] = "saving_telegram"

    await sse_manager.broadcast(current_user.id, {
        "type": "stage_change",
        "upload_id": upload_id,
        "file_name": info["file_name"],
        "stage": "Saving to Telegram",
        "progress": 0.0,
        "current_part": 1,
        "total_parts": info["total_parts"],
    })

    client = await get_user_client(current_user.id, db)
    if not current_user.storage_channel_id:
        channel_id, access_hash = await get_or_create_storage_channel(client)
        current_user.storage_channel_id = channel_id
        current_user.storage_channel_access_hash = access_hash
        db.commit()

    channel_peer = await get_channel_entity(client, current_user)
    total_parts = info["total_parts"]
    total_size = info["total_size"]

    file_record_id = str(uuid.uuid4())
    first_msg_id = None

    try:
        if total_parts > 1:
            # Multi-part chunked upload (> 1.5 GB)
            max_part_size = get_max_part_size(getattr(current_user, "is_premium", False))
            parts_created = []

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
                async def _part_progress(cur, tot):
                    overall_part_prog = cur / tot if tot > 0 else 0.0
                    await sse_manager.broadcast(current_user.id, {
                        "type": "saving_part",
                        "upload_id": upload_id,
                        "file_name": info["file_name"],
                        "stage": "Saving to Telegram",
                        "current_part": part_idx + 1,
                        "total_parts": total_parts,
                        "part_progress": overall_part_prog,
                    })

                # Upload part as uncompressed document to Telegram
                part_caption = f"{info['file_name']}.part{part_idx + 1}"
                msg_id = await upload_file_as_document(
                    client,
                    channel_peer,
                    part_path,
                    part_caption,
                    mime_type="application/octet-stream",
                    progress_callback=_part_progress,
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

            for p in parts_created:
                db.add(p)

        else:
            # Single-part upload (<= 1.5 GB)
            async def _single_progress(cur, tot):
                prog = cur / tot if tot > 0 else 0.0
                await sse_manager.broadcast(current_user.id, {
                    "type": "saving_part",
                    "upload_id": upload_id,
                    "file_name": info["file_name"],
                    "stage": "Saving to Telegram",
                    "current_part": 1,
                    "total_parts": 1,
                    "part_progress": prog,
                })

            first_msg_id = await upload_file_as_document(
                client,
                channel_peer,
                temp_path,
                info["file_name"],
                mime_type=info["mime_type"],
                progress_callback=_single_progress,
            )

        # Create File Model in SQLite
        new_file = FileModel(
            id=file_record_id,
            user_id=current_user.id,
            folder_id=info["folder_id"],
            name=info["file_name"],
            size=info["total_size"],
            mime_type=info["mime_type"],
            sha256=info["sha256"],
            tg_message_id=first_msg_id,
            tg_channel_id=current_user.storage_channel_id,
            is_encrypted=False,
            created_at=datetime.now(timezone.utc),
        )
        db.add(new_file)

        # Update Job
        job = db.query(UploadJobModel).filter(UploadJobModel.id == upload_id).first()
        if job:
            job.status = "done"
            job.progress = 1.0
            job.file_id = file_record_id
        db.commit()
        db.refresh(new_file)

        # Broadcast completed event
        file_resp = FileResponse.model_validate(new_file)
        await sse_manager.broadcast(current_user.id, {
            "type": "completed",
            "upload_id": upload_id,
            "file_name": new_file.name,
            "file": file_resp.model_dump(mode="json"),
        })

        return file_resp

    except FloodWaitError as fwe:
        logger.error(f"Telegram FloodWaitError during upload: {fwe.seconds} seconds")
        await sse_manager.broadcast(current_user.id, {
            "type": "flood_wait",
            "upload_id": upload_id,
            "wait_seconds": fwe.seconds,
            "error": f"Telegram rate limit reached. Auto-resuming in {fwe.seconds}s.",
        })
        raise HTTPException(
            status_code=429,
            detail=f"Telegram flood wait: please wait {fwe.seconds} seconds",
        )

    except Exception as e:
        logger.error(f"Error finalizing upload to Telegram: {e}")
        await sse_manager.broadcast(current_user.id, {
            "type": "failed",
            "upload_id": upload_id,
            "error": str(e),
        })
        raise HTTPException(status_code=500, detail=f"Failed to upload to Telegram: {str(e)}")

    finally:
        # Clean up temp upload directory and remove from active tracking
        shutil.rmtree(info["upload_dir"], ignore_errors=True)
        _active_uploads.pop(upload_id, None)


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

    await sse_manager.broadcast(current_user.id, {
        "type": "canceled",
        "upload_id": upload_id,
    })
    return {"success": True, "message": "Upload canceled"}


@router.get("/events")
async def upload_events_sse(
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Server-Sent Events (SSE) endpoint providing real-time streaming updates
    for active uploads, stages, part segments, and FloodWait warnings.
    """
    async def event_generator():
        q = sse_manager.subscribe(current_user.id)
        try:
            # Initial ping
            yield "event: connected\ndata: {}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    # Wait for next event or 15s keep-alive ping
                    event = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"event: message\ndata: {json.dumps(event)}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            sse_manager.unsubscribe(current_user.id, q)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )

