"""
Integrity check router for TeleVault (Feature T1-2).

Endpoints:
- GET    /api/integrity/status         - Health score, coverage, budget used, settings
- GET    /api/integrity/problems       - Active problem list (missing, corrupted, mismatched)
- GET    /api/integrity/history        - Recent check history (last 20)
- POST   /api/integrity/run            - Trigger manual integrity check (exists, deep, or all)
- POST   /api/integrity/pause          - Pause active integrity jobs
- POST   /api/integrity/settings       - Update budget and verification window
- POST   /api/integrity/recheck/{file_id} - Force immediate recheck of a file
- POST   /api/integrity/mark-lost/{file_id} - Mark a file as lost
- DELETE /api/integrity/remove/{file_id}    - Hard remove an unrecoverable file from index
- POST   /api/integrity/repair/{file_id}    - Attempt repair from mirror
"""

import asyncio
from datetime import datetime, timezone
import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.user import User
from app.services.audit import audit
from app.services.integrity_service import (
    integrity_service,
    CHECK_TYPE_EXISTS,
    CHECK_TYPE_DEEP,
    RESULT_OK,
)
from app.services.job_runner import job_runner, PRIORITY_MAINTENANCE, PRIORITY_USER_ACTION
from app.services.sse_manager import sse_manager

logger = logging.getLogger("televault.integrity_router")

router = APIRouter(prefix="/integrity", tags=["Integrity"])


# ------------------------------------------------------------------------------
# Request & Response Schemas
# ------------------------------------------------------------------------------

class IntegrityRunRequest(BaseModel):
    check_type: str = Field(default="all", description="'exists', 'deep', or 'all'")
    force: bool = Field(default=True, description="Run immediately regardless of time window")


class IntegritySettingsRequest(BaseModel):
    enabled: Optional[bool] = None
    daily_budget_gb: Optional[float] = Field(None, ge=0.1, le=100.0)
    window_start: Optional[str] = Field(None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$|idle")
    window_end: Optional[str] = Field(None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$|idle")
    max_concurrent: Optional[int] = Field(None, ge=1, le=5)


# ------------------------------------------------------------------------------
# API Endpoints
# ------------------------------------------------------------------------------

@router.get("/status")
def get_integrity_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns live health score, coverage breakdown, budget utilization, and schedule settings.
    """
    health = integrity_service.get_health_score(current_user.id)
    daily_budget_gb = round(current_user.integrity_daily_budget_bytes / (1024 ** 3), 2)
    bytes_checked_today_mb = round(current_user.integrity_bytes_checked_today / (1024 ** 2), 2)

    return {
        **health,
        "bytes_checked_today_mb": bytes_checked_today_mb,
        "daily_budget_gb": daily_budget_gb,
        "settings": {
            "enabled": current_user.integrity_enabled,
            "daily_budget_bytes": current_user.integrity_daily_budget_bytes,
            "daily_budget_gb": daily_budget_gb,
            "window_start": current_user.integrity_window_start,
            "window_end": current_user.integrity_window_end,
            "max_concurrent": current_user.integrity_max_concurrent,
        },
    }


@router.get("/problems")
def list_integrity_problems(
    current_user: User = Depends(get_current_user),
):
    """
    Returns list of active integrity problems across the user's files and parts.
    """
    problems = integrity_service.get_problems(current_user.id)
    return {"problems": problems, "count": len(problems)}


@router.get("/history")
def get_integrity_history(
    limit: int = 20,
    current_user: User = Depends(get_current_user),
):
    """
    Returns the latest 20 integrity check events.
    """
    history = integrity_service.get_history(current_user.id, limit=min(limit, 100))
    return {"history": history, "count": len(history)}


@router.post("/run")
async def trigger_integrity_run(
    req: IntegrityRunRequest = IntegrityRunRequest(),
    current_user: User = Depends(get_current_user),
):
    """
    Triggers a manual integrity check run via the background JobRunner.
    """
    job_id = f"integrity_{current_user.id}_{int(datetime.now(timezone.utc).timestamp())}"
    enqueued_id = await job_runner.enqueue_job(
        user_id=current_user.id,
        job_type="integrity.cycle",
        payload={
            "user_id": current_user.id,
            "check_type": req.check_type,
            "force": req.force,
        },
        priority=PRIORITY_USER_ACTION if req.force else PRIORITY_MAINTENANCE,
        job_id=job_id,
    )

    await audit(
        event_type="integrity.manual_run_triggered",
        target_type="job",
        target_id=enqueued_id,
        details={"check_type": req.check_type, "force": req.force},
        user_id=current_user.id,
    )

    return {
        "message": f"Integrity check ({req.check_type}) started",
        "job_id": enqueued_id,
    }


@router.post("/pause")
async def pause_integrity_jobs(
    current_user: User = Depends(get_current_user),
):
    """
    Pauses any running or pending integrity checks for this user.
    """
    # Cancel active or queued integrity jobs for user
    cancelled = await job_runner.cancel_jobs_by_type("integrity.cycle", user_id=current_user.id)
    await audit(
        event_type="integrity.paused",
        target_type="user",
        target_id=str(current_user.id),
        details={"cancelled_jobs": cancelled},
        user_id=current_user.id,
    )
    return {"message": "Integrity checks paused", "cancelled_jobs": cancelled}


@router.post("/settings")
async def update_integrity_settings(
    req: IntegritySettingsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Updates daily budget and schedule settings for integrity checking.
    """
    user = db.query(User).filter(User.id == current_user.id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    changed = {}
    if req.enabled is not None:
        user.integrity_enabled = req.enabled
        changed["enabled"] = req.enabled
    if req.daily_budget_gb is not None:
        user.integrity_daily_budget_bytes = int(req.daily_budget_gb * (1024 ** 3))
        changed["daily_budget_gb"] = req.daily_budget_gb
    if req.window_start is not None:
        user.integrity_window_start = req.window_start
        changed["window_start"] = req.window_start
    if req.window_end is not None:
        user.integrity_window_end = req.window_end
        changed["window_end"] = req.window_end
    if req.max_concurrent is not None:
        user.integrity_max_concurrent = req.max_concurrent
        changed["max_concurrent"] = req.max_concurrent

    db.commit()

    await audit(
        event_type="integrity.settings_updated",
        target_type="user",
        target_id=str(current_user.id),
        details=changed,
        user_id=current_user.id,
    )

    return {
        "message": "Integrity settings updated",
        "settings": {
            "enabled": user.integrity_enabled,
            "daily_budget_gb": round(user.integrity_daily_budget_bytes / (1024 ** 3), 2),
            "window_start": user.integrity_window_start,
            "window_end": user.integrity_window_end,
            "max_concurrent": user.integrity_max_concurrent,
        },
    }


@router.post("/recheck/{file_id}")
async def recheck_file(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Triggers an immediate recheck (both existence and deep) for a specific file.
    """
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="File not found")

    job_id = f"recheck_{file_id}_{int(datetime.now(timezone.utc).timestamp())}"
    enqueued_id = await job_runner.enqueue_job(
        user_id=current_user.id,
        job_type="integrity.recheck_item",
        payload={"user_id": current_user.id, "file_id": file_id},
        priority=PRIORITY_USER_ACTION,
        job_id=job_id,
    )

    await audit(
        event_type="integrity.recheck_requested",
        target_type="file",
        target_id=file_id,
        details={"file_name": f.name},
        user_id=current_user.id,
    )

    return {"message": "Recheck enqueued", "job_id": enqueued_id, "file_id": file_id}


@router.post("/mark-lost/{file_id}")
async def mark_file_lost(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Marks a damaged or missing file as permanently lost.
    """
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at == None,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="File not found")

    f.is_lost = True
    db.commit()

    await audit(
        event_type="integrity.marked_lost",
        target_type="file",
        target_id=file_id,
        details={"file_name": f.name},
        user_id=current_user.id,
    )

    await sse_manager.broadcast(
        current_user.id,
        "integrity.problem",
        {
            "file_id": file_id,
            "file_name": f.name,
            "result": "lost",
            "error": "Marked as lost by user",
            "checked_at": datetime.now(timezone.utc).isoformat(),
        },
    )

    return {"message": "File marked as lost", "file_id": file_id, "is_lost": True}


@router.delete("/remove/{file_id}")
async def remove_file_from_index(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Permanently purges an unrecoverable file from the TeleVault index.
    Does not attempt Telegram deletion since the file is missing/lost.
    """
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="File not found")

    file_name = f.name
    # Delete file parts first
    db.query(FilePartModel).filter(FilePartModel.file_id == file_id).delete()
    db.delete(f)
    db.commit()

    await audit(
        event_type="integrity.removed_from_index",
        target_type="file",
        target_id=file_id,
        details={"file_name": file_name},
        user_id=current_user.id,
    )

    await sse_manager.broadcast(
        current_user.id,
        "integrity.resolved",
        {
            "file_id": file_id,
            "file_name": file_name,
            "resolved_by": "removed_from_index",
            "checked_at": datetime.now(timezone.utc).isoformat(),
        },
    )

    return {"message": "File removed from index", "file_id": file_id}


@router.post("/repair/{file_id}")
async def repair_file_from_mirror(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Attempts to repair a corrupt or missing file from a secondary mirror.
    """
    f = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
    ).first()
    if not f:
        raise HTTPException(status_code=404, detail="File not found")

    from app.services.mirror_service import repair_file_from_mirror as do_repair_from_mirror

    try:
        res = await do_repair_from_mirror(file_id=file_id, user_id=current_user.id)
    except ValueError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
    except Exception as e:
        logger.error(f"Repair from mirror failed for file {file_id}: {e}", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Repair failed: {str(e)}",
        )

    await audit(
        event_type="integrity.repaired_from_mirror",
        target_type="file",
        target_id=file_id,
        details={"file_name": f.name, "repaired_parts": res.get("repaired_parts")},
        user_id=current_user.id,
    )

    await sse_manager.broadcast(
        current_user.id,
        "integrity.resolved",
        {
            "file_id": file_id,
            "file_name": f.name,
            "resolved_by": "repaired_from_mirror",
            "checked_at": datetime.now(timezone.utc).isoformat(),
        },
    )

    return {
        "message": "File repaired from mirror successfully",
        "file_id": file_id,
        "repaired_parts": res.get("repaired_parts"),
    }
