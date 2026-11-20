import hashlib
import os
import uuid
from datetime import datetime, timezone
from typing import List, Optional
import aiofiles
from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, or_
from sqlalchemy.orm import Session
from app.config import get_settings
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.schemas.file import FileListResponse, FileResponse, FileUpdate
from app.services.telegram_client import (
    get_channel_entity,
    get_or_create_storage_channel,
    get_user_client,
    stream_telegram_file,
    upload_file_as_document,
)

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
    Uses force_document=True to preserve original quality without compression.
    """
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename cannot be empty")

    # Validate folder_id if provided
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

        # Upload as document to guarantee no compression
        tg_message_id = await upload_file_as_document(
            client=client,
            channel_peer=channel_peer,
            file_path=temp_path,
            file_name=file.filename,
            mime_type=file.content_type
        )

        # Save metadata to DB
        new_file = FileModel(
            user_id=current_user.id,
            folder_id=clean_folder_id,
            name=file.filename,
            size=total_size,
            mime_type=file.content_type or "application/octet-stream",
            sha256=sha256_hash,
            tg_message_id=tg_message_id,
            tg_channel_id=current_user.storage_channel_id,
            is_encrypted=False
        )
        db.add(new_file)
        db.commit()
        db.refresh(new_file)

        return FileResponse.model_validate(new_file)

    finally:
        # Ensure temporary file is always cleaned up
        if os.path.exists(temp_path):
            try:
                os.remove(temp_path)
            except OSError:
                pass


@router.get("", response_model=FileListResponse)
async def list_files(
    folder_id: Optional[str] = Query(None, description="Filter by folder ID, 'root' for root only, or omit for all"),
    media_type: Optional[str] = Query(None, description="'media', 'photos', 'videos'"),
    skip: int = 0,
    limit: int = 50,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Lists files for the current authenticated user, with folder filtering and media filtering."""
    query = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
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
    if media_type in ["media", "photos", "videos"]:
        files = query.order_by(func.coalesce(FileModel.taken_at, FileModel.created_at).desc()).offset(skip).limit(limit).all()
    else:
        files = query.order_by(FileModel.created_at.desc()).offset(skip).limit(limit).all()

    return FileListResponse(
        files=[FileResponse.model_validate(f) for f in files],
        total=total
    )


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
    HTTP 206 Partial Content Range streaming for video/audio seek playback.
    Allows scrubbing without loading entire media files into browser memory.
    """
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    file_size = file_record.size
    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user)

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

    file_stream = stream_telegram_file(
        client=client,
        channel_peer=channel_peer,
        message_id=file_record.tg_message_id,
        offset=offset,
        limit=limit
    )

    return StreamingResponse(
        file_stream,
        status_code=status_code,
        headers=headers,
        media_type=file_record.mime_type or "application/octet-stream"
    )


@router.get("/{file_id}/download")
async def download_file(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Streams file back directly from Telegram storage channel."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user)

    file_stream = stream_telegram_file(
        client=client,
        channel_peer=channel_peer,
        message_id=file_record.tg_message_id
    )

    return StreamingResponse(
        file_stream,
        media_type=file_record.mime_type or "application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{file_record.name}"',
            "Content-Length": str(file_record.size),
            "Accept-Ranges": "bytes"
        }
    )


@router.delete("/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_file(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Soft deletes a file into trash."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    file_record.deleted_at = datetime.now(timezone.utc)
    db.commit()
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

    if req.name is not None:
        new_name = req.name.strip()
        if not new_name:
            raise HTTPException(status_code=400, detail="File name cannot be empty")
        file_record.name = new_name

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
        file_record.folder_id = target_folder

    file_record.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(file_record)
    return FileResponse.model_validate(file_record)
