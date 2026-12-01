"""
Unified SSE events endpoint and active-state reconciliation endpoints.

Provides:
  - GET /api/events          – SSE stream with Last-Event-ID resume
  - GET /api/uploads/active  – snapshot of in-flight uploads for reconciliation
  - GET /api/import/jobs/active – snapshot of in-flight import jobs
"""

import asyncio
import json
import logging
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.services.sse_manager import HEARTBEAT_INTERVAL, sse_manager

logger = logging.getLogger("televault.events")
router = APIRouter(tags=["events"])


@router.get("/events")
async def unified_events_sse(
    request: Request,
    current_user: User = Depends(get_current_user),
    last_event_id: Optional[int] = Query(None, alias="last_event_id"),
):
    """
    Server-Sent Events endpoint.
    Authenticates via query param `token` (handled by get_current_user fallback).
    Supports reconnection via `Last-Event-ID` header or `last_event_id` query param.
    """
    # Prefer the standard header, fall back to query param
    header_val = request.headers.get("Last-Event-ID")
    resume_id: Optional[int] = None
    if header_val is not None:
        try:
            resume_id = int(header_val)
        except (ValueError, TypeError):
            pass
    if resume_id is None and last_event_id is not None:
        resume_id = last_event_id

    async def event_generator():
        q = sse_manager.subscribe(current_user.id)
        try:
            # Replay missed events if reconnecting
            if resume_id is not None:
                for frame in sse_manager.replay(current_user.id, resume_id):
                    yield frame

            # Initial connected ping
            yield "event: connected\ndata: {}\n\n"

            while True:
                if await request.is_disconnected():
                    break
                try:
                    frame = await asyncio.wait_for(q.get(), timeout=HEARTBEAT_INTERVAL)
                    yield frame
                except asyncio.TimeoutError:
                    # Emit named heartbeat event so browser EventSource listeners reset idle timer
                    yield "event: heartbeat\ndata: {}\n\n"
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


@router.get("/uploads/active")
async def get_active_uploads(
    current_user: User = Depends(get_current_user),
):
    """
    Returns the current in-memory state of all active uploads for this user.
    Used for state reconciliation on reconnect.
    """
    # Import here to avoid circular import at module level
    from app.routers.uploads import _active_uploads

    result = []
    for upload_id, info in _active_uploads.items():
        if info.get("user_id") != current_user.id:
            continue
        result.append({
            "upload_id": upload_id,
            "file_name": info.get("file_name"),
            "total_size": info.get("total_size"),
            "received_bytes": info.get("received_bytes", 0),
            "stage": info.get("stage"),
            "status": info.get("status"),
            "total_parts": info.get("total_parts"),
            "current_part": info.get("current_part"),
        })
    return {"uploads": result}


@router.get("/import/jobs/active")
async def get_active_import_jobs(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns the current state of all active import jobs for this user (in-memory + DB).
    Used for state reconciliation on reconnect.
    """
    from app.services.import_manager import _import_jobs
    from app.models.import_job import ImportJob

    result = []
    seen_ids = set()

    # 1. In-memory active jobs
    for job_id, info in _import_jobs.items():
        if info.get("user_id") != current_user.id:
            continue
        seen_ids.add(job_id)
        result.append({
            "job_id": job_id,
            "source_id": info.get("source_id"),
            "status": info.get("status"),
            "phase": info.get("phase", "indexing"),
            "total": info.get("total", 0),
            "processed": info.get("processed", 0),
            "imported": info.get("imported", 0),
            "skipped": info.get("skipped", 0),
            "errors": info.get("errors", 0),
            "bytes_indexed": info.get("bytes_indexed", 0),
            "items_per_s": info.get("items_per_s", 0.0),
            "current_file_name": info.get("current_file_name"),
            "eta_seconds": info.get("eta_seconds"),
            "error_message": info.get("error_message"),
        })

    # 2. Database active jobs (e.g. after crash / restart)
    try:
        active_db_jobs = db.query(ImportJob).filter(
            ImportJob.user_id == current_user.id,
            ImportJob.status.in_(["running", "counting", "paused"])
        ).all()
        for dj in active_db_jobs:
            if dj.id not in seen_ids:
                seen_ids.add(dj.id)
                result.append({
                    "job_id": dj.id,
                    "source_id": dj.source_id,
                    "status": dj.status,
                    "phase": dj.phase,
                    "total": dj.total,
                    "processed": dj.scanned,
                    "imported": dj.indexed,
                    "skipped": dj.skipped,
                    "errors": dj.failed,
                    "bytes_indexed": dj.bytes_indexed,
                    "items_per_s": dj.items_per_s,
                    "current_file_name": dj.current_file_name,
                    "eta_seconds": None,
                    "error_message": dj.error_message,
                })
    except Exception as db_e:
        logger.debug(f"Could not query active DB import jobs: {db_e}")

    return {"jobs": result}
