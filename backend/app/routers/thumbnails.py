from typing import List, Optional
from fastapi import APIRouter, Depends
from pydantic import BaseModel
from app.models.user import User
from app.routers.auth import get_current_user
from app.services.thumbnail_worker import (
    enqueue_thumbnails_batch,
    get_thumbnail_status_counts,
    retry_all_failed_thumbnails,
    run_backfill_job,
)

router = APIRouter(prefix="/thumbnails", tags=["thumbnails"])


class PrioritizeRequest(BaseModel):
    file_ids: List[str]
    priority: int = 2


@router.post("/prioritize")
async def prioritize_thumbnails(
    req: PrioritizeRequest,
    current_user: User = Depends(get_current_user)
):
    """Prioritizes thumbnail generation for currently visible files in viewport."""
    count = await enqueue_thumbnails_batch(req.file_ids, priority=req.priority)
    return {
        "message": f"Prioritized {count} thumbnails",
        "prioritized_count": count,
        "status": get_thumbnail_status_counts()
    }


@router.get("/status")
def get_status(current_user: User = Depends(get_current_user)):
    """Returns thumbnail worker queue status, in-progress items, and file status counts."""
    return get_thumbnail_status_counts()


@router.post("/retry-failed")
async def retry_failed(current_user: User = Depends(get_current_user)):
    """Resets attempts on all failed files and enqueues them for regeneration."""
    count = retry_all_failed_thumbnails()
    return {
        "message": f"Queued {count} failed thumbnails for retry",
        "retried_count": count,
        "status": get_thumbnail_status_counts()
    }


@router.post("/backfill")
async def backfill(current_user: User = Depends(get_current_user)):
    """Enqueues all pending/missing files for the current user."""
    await run_backfill_job(current_user.id)
    return {
        "message": "Thumbnail backfill started",
        "status": get_thumbnail_status_counts()
    }
