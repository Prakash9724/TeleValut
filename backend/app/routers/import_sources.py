import asyncio
from datetime import datetime, timezone
import logging
from typing import List, Optional
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.import_source import ImportSource
from app.models.user import User
from app.schemas.import_source import (
    ChannelDiscoveryItem,
    ImportConnectRequest,
    ImportJobProgress,
    ImportSourceResponse,
    ImportStartRequest,
    ScanPreviewResponse,
    SyncResponse,
)
from app.services.import_manager import (
    cancel_import_job,
    connect_source,
    get_import_job,
    get_scan_job,
    list_user_channels,
    pause_import_job,
    resume_import_job,
    run_scan_channel,
    start_import_task,
    sync_channel_source,
)
from app.services.telegram_client import get_user_client

logger = logging.getLogger("televault.routers.import_sources")

router = APIRouter(prefix="/import", tags=["import"])


@router.get("/channels", response_model=List[ChannelDiscoveryItem])
async def get_channels(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Lists dialogs that are channels/supergroups or Saved Messages where history can be read."""
    client = await get_user_client(current_user)
    channels = await list_user_channels(client, current_user, db)
    return channels


@router.post("/connect", response_model=ImportSourceResponse)
async def connect_channel(
    req: ImportConnectRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Connects a Telegram channel or Saved Messages as an import source."""
    source = await connect_source(current_user, req.channel_id, db)
    # Count files
    count = db.query(func.count(FileModel.id)).filter(
        FileModel.user_id == current_user.id,
        FileModel.tg_channel_id == source.tg_channel_id,
        FileModel.deleted_at == None
    ).scalar() or 0
    resp = ImportSourceResponse.model_validate(source)
    resp.total_files_indexed = count
    return resp


@router.get("/sources", response_model=List[ImportSourceResponse])
async def list_sources(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Lists all connected import sources for the current user."""
    sources = db.query(ImportSource).filter(ImportSource.user_id == current_user.id).all()
    results = []
    for s in sources:
        count = db.query(func.count(FileModel.id)).filter(
            FileModel.user_id == current_user.id,
            FileModel.tg_channel_id == s.tg_channel_id,
            FileModel.deleted_at == None
        ).scalar() or 0
        r = ImportSourceResponse.model_validate(s)
        r.total_files_indexed = count
        results.append(r)
    return results


@router.post("/{source_id}/scan", response_model=ScanPreviewResponse)
async def scan_channel(
    source_id: str,
    background_tasks: BackgroundTasks,
    async_mode: bool = Query(False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Scans channel history to produce a preview summary without writing files."""
    source = db.query(ImportSource).filter(
        ImportSource.id == source_id,
        ImportSource.user_id == current_user.id
    ).first()
    if not source:
        raise HTTPException(status_code=404, detail="Import source not found")

    job_id = str(uuid.uuid4())
    if async_mode:
        background_tasks.add_task(run_scan_channel, current_user, source, None, job_id)
        return ScanPreviewResponse(source_id=source.id, job_id=job_id)

    # Inline scan
    preview = await run_scan_channel(current_user, source, None, job_id=None)
    return preview


@router.get("/scan/{job_id}")
async def get_scan_status(
    job_id: str,
    current_user: User = Depends(get_current_user)
):
    """Polls progress of an async scan job."""
    job = get_scan_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Scan job not found")
    return job


@router.post("/{source_id}/start", response_model=ImportJobProgress)
async def start_import(
    source_id: str,
    req: ImportStartRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Starts indexing files from the channel into TeleVault."""
    source = db.query(ImportSource).filter(
        ImportSource.id == source_id,
        ImportSource.user_id == current_user.id
    ).first()
    if not source:
        raise HTTPException(status_code=404, detail="Import source not found")

    job_id = str(uuid.uuid4())
    asyncio.create_task(
        start_import_task(
            user_id=current_user.id,
            source_id=source.id,
            job_id=job_id,
            destination=req.destination,
            root_folder_id=req.root_folder_id,
            include_types=req.include_types,
            skip_existing=req.skip_existing,
            use_caption_as_name=req.use_caption_as_name,
            auto_sync=req.auto_sync
        )
    )

    return ImportJobProgress(
        job_id=job_id,
        source_id=source.id,
        status="running"
    )


@router.get("/jobs/{job_id}", response_model=ImportJobProgress)
async def get_job_progress(
    job_id: str,
    current_user: User = Depends(get_current_user)
):
    """Polls progress of an import job."""
    job = get_import_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Import job not found")
    return ImportJobProgress(**{k: v for k, v in job.items() if not k.startswith("_")})


@router.post("/jobs/{job_id}/pause")
async def pause_job(
    job_id: str,
    current_user: User = Depends(get_current_user)
):
    """Pauses an ongoing import job."""
    if not pause_import_job(job_id):
        raise HTTPException(status_code=404, detail="Import job not found")
    return {"message": "Job paused"}


@router.post("/jobs/{job_id}/resume")
async def resume_job(
    job_id: str,
    current_user: User = Depends(get_current_user)
):
    """Resumes a paused import job."""
    if not resume_import_job(job_id):
        raise HTTPException(status_code=404, detail="Import job not found")
    return {"message": "Job resumed"}


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(
    job_id: str,
    current_user: User = Depends(get_current_user)
):
    """Cancels an ongoing import job."""
    if not cancel_import_job(job_id):
        raise HTTPException(status_code=404, detail="Import job not found")
    return {"message": "Job cancelled"}


@router.post("/{source_id}/sync", response_model=SyncResponse)
async def sync_source(
    source_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Performs incremental sync and missing file sweep."""
    source = db.query(ImportSource).filter(
        ImportSource.id == source_id,
        ImportSource.user_id == current_user.id
    ).first()
    if not source:
        raise HTTPException(status_code=404, detail="Import source not found")

    res = await sync_channel_source(current_user, source, None)
    return SyncResponse(**res)


@router.post("/{source_id}/disconnect", status_code=status.HTTP_200_OK)
async def disconnect_source(
    source_id: str,
    remove_indexed_files: bool = Query(False),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Disconnects an import source, optionally removing all its indexed files from TeleVault."""
    source = db.query(ImportSource).filter(
        ImportSource.id == source_id,
        ImportSource.user_id == current_user.id
    ).first()
    if not source:
        raise HTTPException(status_code=404, detail="Import source not found")

    if remove_indexed_files:
        db.query(FileModel).filter(
            FileModel.user_id == current_user.id,
            FileModel.tg_channel_id == source.tg_channel_id
        ).delete(synchronize_session=False)

    db.delete(source)
    db.commit()
    return {"message": "Import source disconnected successfully"}

