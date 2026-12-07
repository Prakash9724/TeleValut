import asyncio
from datetime import datetime, timedelta, timezone
import logging
from typing import Any, Dict, List, Optional
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, asc, desc, func, or_
from sqlalchemy.orm import Session

from app.database import SessionLocal, get_db
from app.dependencies import get_current_user
from app.models.device import Device
from app.models.file import File as FileModel
from app.models.import_source import ImportSource
from app.models.sync import SyncItem, SyncRun
from app.models.user import User
from app.services.sse_manager import sse_manager
from app.services.sync_service import (
    ERROR_GROUP_LABELS,
    batch_insert_sync_items,
    classify_error_code,
    decode_keyset_cursor,
    encode_keyset_cursor,
    ensure_utc,
    prune_old_sync_history,
    serialize_sync_item,
    serialize_sync_run,
)

logger = logging.getLogger("televault.routers.sync")

router = APIRouter(prefix="/sync", tags=["sync"])


class SyncRetryRequest(BaseModel):
    all_failed: bool = False
    run_id: Optional[str] = None
    item_ids: List[str] = Field(default_factory=list, max_length=500)


class SyncSkipRequest(BaseModel):
    all_attention: bool = False
    item_ids: List[str] = Field(default_factory=list, max_length=500)


class SyncStartRequest(BaseModel):
    source_id: Optional[str] = None


class SyncControlRequest(BaseModel):
    job_id: Optional[str] = None
    run_id: Optional[str] = None


class DeviceSyncItemInput(BaseModel):
    file_id: Optional[str] = None
    file_ref: Optional[str] = None
    name: str = Field(..., min_length=1, max_length=255)
    kind: str = Field("photo", max_length=32)
    size: int = Field(0, ge=0)
    status: str = Field("synced", max_length=32)
    error_code: Optional[str] = Field(None, max_length=64)
    error_message: Optional[str] = None
    processed_at: Optional[datetime] = None


class DeviceRunReportRequest(BaseModel):
    run_id: Optional[str] = None
    device_id: str = Field(..., min_length=1, max_length=128)
    device_name: str = Field("Android Device", min_length=1, max_length=255)
    status: str = Field("running", max_length=32)  # running, paused, completed, failed, cancelled
    phase: str = Field("uploading", max_length=32)
    total_count: int = Field(0, ge=0)
    synced_count: int = Field(0, ge=0)
    photo_count: int = Field(0, ge=0)
    video_count: int = Field(0, ge=0)
    document_count: int = Field(0, ge=0)
    audio_count: int = Field(0, ge=0)
    other_count: int = Field(0, ge=0)
    bytes_total: int = Field(0, ge=0)
    failed_count: int = Field(0, ge=0)
    skipped_count: int = Field(0, ge=0)
    items_per_s: float = Field(0.0, ge=0.0)
    eta_seconds: Optional[float] = None
    error_summary: Optional[str] = None
    items: List[DeviceSyncItemInput] = Field(default_factory=list, max_length=500)


def _compute_next_scheduled(sources: List[ImportSource]) -> Optional[str]:
    intervals = {"15m": 15, "1h": 60, "1d": 1440}
    candidates: List[datetime] = []
    now = datetime.now(timezone.utc)
    for src in sources:
        mins = intervals.get((src.auto_sync or "").lower())
        if not mins:
            continue
        base = ensure_utc(src.last_synced_at) or now
        candidates.append(base + timedelta(minutes=mins))
    if not candidates:
        return None
    return min(candidates).isoformat()


@router.get("/summary")
def get_sync_summary(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns unified header summary for both channel import syncs and mobile device backups.
    Fast O(1)/indexed aggregate queries (<300ms even with 100k historical entries).
    """
    from app.services.import_manager import _import_jobs

    active_runs = (
        db.query(SyncRun)
        .filter(
            SyncRun.user_id == current_user.id,
            SyncRun.status.in_(["running", "paused"]),
        )
        .order_by(SyncRun.started_at.desc())
        .limit(5)
        .all()
    )

    latest_completed = (
        db.query(SyncRun)
        .filter(
            SyncRun.user_id == current_user.id,
            SyncRun.status.in_(["completed", "failed", "cancelled"]),
        )
        .order_by(SyncRun.started_at.desc())
        .first()
    )

    sources = db.query(ImportSource).filter(ImportSource.user_id == current_user.id).all()
    devices = db.query(Device).filter(Device.user_id == current_user.id).all()

    attention_rows = (
        db.query(SyncItem.error_code, func.count(SyncItem.id))
        .filter(
            SyncItem.user_id == current_user.id,
            SyncItem.status == "failed",
        )
        .group_by(SyncItem.error_code)
        .all()
    )
    attention_by_error: Dict[str, int] = {k: 0 for k in ERROR_GROUP_LABELS}
    attention_count = 0
    for code, cnt in attention_rows:
        norm = code if code in attention_by_error else "other"
        attention_by_error[norm] += int(cnt or 0)
        attention_count += int(cnt or 0)

    active_run_payload: Optional[Dict[str, Any]] = None
    if active_runs:
        primary = active_runs[0]
        active_run_payload = serialize_sync_run(primary)
        # Overlay live in-memory import progress if present so SSE/summary match immediately
        if primary.job_id and primary.job_id in _import_jobs:
            mem = _import_jobs[primary.job_id]
            processed = int(mem.get("processed", 0) or 0)
            total = int(mem.get("total", 0) or active_run_payload["total_count"])
            active_run_payload.update({
                "status": mem.get("status", active_run_payload["status"]),
                "phase": mem.get("phase", active_run_payload["phase"]),
                "total_count": total,
                "synced_count": int(mem.get("imported", 0) or 0),
                "skipped_count": int(mem.get("skipped", 0) or 0),
                "failed_count": int(mem.get("errors", 0) or 0),
                "bytes_total": int(mem.get("bytes_indexed", 0) or 0),
                "items_per_s": float(mem.get("items_per_s", 0.0) or 0.0),
                "eta_seconds": mem.get("eta_seconds"),
                "remaining_count": max(0, total - processed),
            })
        else:
            processed = (
                active_run_payload["synced_count"]
                + active_run_payload["failed_count"]
                + active_run_payload["skipped_count"]
            )
            active_run_payload["remaining_count"] = max(0, active_run_payload["total_count"] - processed)

    pending_device_items = sum(int(d.pending_sync_count or 0) for d in devices)
    if active_run_payload:
        state = "paused" if active_run_payload["status"] == "paused" else "syncing"
        wait_reason = None
    elif pending_device_items > 0 and any(not d.auto_backup_enabled for d in devices):
        state = "paused"
        wait_reason = "Mobile auto-backup paused"
    elif attention_count > 0:
        state = "needs_attention"
        wait_reason = f"{attention_count} item(s) need attention"
    else:
        state = "up_to_date"
        wait_reason = None

    last_sync_dates: List[datetime] = []
    if latest_completed and latest_completed.finished_at:
        last_sync_dates.append(ensure_utc(latest_completed.finished_at))
    for s in sources:
        if s.last_synced_at:
            last_sync_dates.append(ensure_utc(s.last_synced_at))
    for d in devices:
        if d.last_sync_at:
            last_sync_dates.append(ensure_utc(d.last_sync_at))
    last_sync_at = max(last_sync_dates).isoformat() if last_sync_dates else None

    stats_agg = (
        db.query(
            func.count(SyncRun.id),
            func.coalesce(func.sum(SyncRun.synced_count), 0),
            func.coalesce(func.sum(SyncRun.bytes_total), 0),
        )
        .filter(SyncRun.user_id == current_user.id)
        .first()
    )

    return {
        "state": state,
        "wait_reason": wait_reason,
        "last_sync_at": last_sync_at,
        "next_scheduled_at": _compute_next_scheduled(sources),
        "active_run": active_run_payload,
        "latest_run": serialize_sync_run(latest_completed) if latest_completed else None,
        "attention_count": attention_count,
        "attention_by_error": attention_by_error,
        "totals": {
            "runs": int(stats_agg[0] or 0),
            "synced_files": int(stats_agg[1] or 0),
            "bytes_total": int(stats_agg[2] or 0),
        },
        "sources": [
            {
                "id": s.id,
                "title": s.title,
                "tg_channel_id": s.tg_channel_id,
                "status": s.status,
                "auto_sync": s.auto_sync,
                "last_synced_at": ensure_utc(s.last_synced_at).isoformat() if s.last_synced_at else None,
            }
            for s in sources
        ],
        "devices": [
            {
                "id": d.id,
                "device_id": d.device_id,
                "device_name": d.device_name,
                "model": d.model,
                "auto_backup_enabled": bool(d.auto_backup_enabled),
                "pending_sync_count": int(d.pending_sync_count or 0),
                "last_sync_at": ensure_utc(d.last_sync_at).isoformat() if d.last_sync_at else None,
            }
            for d in devices
        ],
    }


@router.get("/active")
def get_active_sync_items(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns ONLY currently processing items + up to the next 10 queued items (max 20 rows total).
    Completed files never remain here.
    """
    from app.services.import_manager import _import_jobs

    active_items: List[Dict[str, Any]] = []
    for job_id, info in _import_jobs.items():
        if info.get("user_id") != current_user.id:
            continue
        if info.get("status") not in ("running", "counting", "paused"):
            continue
        for item in (info.get("active_items") or [])[:20]:
            active_items.append(item)

    if len(active_items) < 20:
        db_active = (
            db.query(SyncItem)
            .filter(
                SyncItem.user_id == current_user.id,
                SyncItem.status.in_(["processing", "queued"]),
            )
            .order_by(
                SyncItem.status.asc(),  # processing before queued
                SyncItem.processed_at.desc(),
            )
            .limit(20 - len(active_items))
            .all()
        )
        seen_ids = {i.get("id") for i in active_items}
        for row in db_active:
            if row.id not in seen_ids:
                active_items.append(serialize_sync_item(row))

    return {
        "items": active_items[:20],
        "count": min(20, len(active_items)),
    }


@router.get("/attention")
def get_attention_items(
    error_code: Optional[str] = Query(None),
    run_id: Optional[str] = Query(None),
    cursor: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Cursor-paginated list of failed or skipped items requiring attention, grouped by error type."""
    base_filter = [
        SyncItem.user_id == current_user.id,
        SyncItem.status == "failed",
    ]
    if run_id:
        base_filter.append(SyncItem.run_id == run_id)

    # Group summary across all matching failed items
    grp_rows = (
        db.query(SyncItem.error_code, func.count(SyncItem.id))
        .filter(*base_filter)
        .group_by(SyncItem.error_code)
        .all()
    )
    groups: Dict[str, int] = {k: 0 for k in ERROR_GROUP_LABELS}
    total = 0
    for code, cnt in grp_rows:
        norm = code if code in groups else "other"
        groups[norm] += int(cnt or 0)
        total += int(cnt or 0)

    q = db.query(SyncItem).filter(*base_filter)
    if error_code:
        if error_code == "other":
            q = q.filter(or_(SyncItem.error_code == None, ~SyncItem.error_code.in_(["no_permission", "file_too_large", "telegram_wait", "network"])))
        else:
            q = q.filter(SyncItem.error_code == error_code)

    decoded = decode_keyset_cursor(cursor)
    if decoded:
        c_ts, c_id = decoded
        q = q.filter(
            or_(
                SyncItem.processed_at < c_ts,
                and_(SyncItem.processed_at == c_ts, SyncItem.id < c_id),
            )
        )

    rows = (
        q.order_by(SyncItem.processed_at.desc(), SyncItem.id.desc())
        .limit(limit + 1)
        .all()
    )
    has_more = len(rows) > limit
    page = rows[:limit]
    next_cursor = (
        encode_keyset_cursor(page[-1].processed_at, page[-1].id)
        if has_more and page
        else None
    )

    return {
        "items": [serialize_sync_item(r) for r in page],
        "groups": groups,
        "total": total,
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


@router.get("/runs")
def list_sync_runs(
    type_filter: Optional[str] = Query(None, alias="type"),
    cursor: Optional[str] = Query(None),
    limit: int = Query(30, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Cursor-paginated history log of sync runs (never individual files)."""
    q = db.query(SyncRun).filter(SyncRun.user_id == current_user.id)
    if type_filter in ("device", "import"):
        q = q.filter(SyncRun.type == type_filter)

    decoded = decode_keyset_cursor(cursor)
    if decoded:
        c_ts, c_id = decoded
        q = q.filter(
            or_(
                SyncRun.started_at < c_ts,
                and_(SyncRun.started_at == c_ts, SyncRun.id < c_id),
            )
        )

    rows = q.order_by(SyncRun.started_at.desc(), SyncRun.id.desc()).limit(limit + 1).all()
    has_more = len(rows) > limit
    page = rows[:limit]
    next_cursor = (
        encode_keyset_cursor(page[-1].started_at, page[-1].id)
        if has_more and page
        else None
    )

    return {
        "runs": [serialize_sync_run(r) for r in page],
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


@router.get("/runs/{run_id}")
def get_sync_run_detail(
    run_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns summary and fast SQL facet counts for a specific run."""
    run = (
        db.query(SyncRun)
        .filter(SyncRun.id == run_id, SyncRun.user_id == current_user.id)
        .first()
    )
    if not run:
        raise HTTPException(status_code=404, detail="Sync run not found")

    status_counts = {
        k: int(v or 0)
        for k, v in db.query(SyncItem.status, func.count(SyncItem.id))
        .filter(SyncItem.run_id == run_id, SyncItem.user_id == current_user.id)
        .group_by(SyncItem.status)
        .all()
    }
    kind_counts = {
        k: int(v or 0)
        for k, v in db.query(SyncItem.kind, func.count(SyncItem.id))
        .filter(SyncItem.run_id == run_id, SyncItem.user_id == current_user.id)
        .group_by(SyncItem.kind)
        .all()
    }

    payload = serialize_sync_run(run)
    payload["status_counts"] = status_counts
    payload["kind_counts"] = kind_counts
    return payload


@router.get("/runs/{run_id}/items")
def list_sync_run_items(
    run_id: str,
    status_filter: Optional[str] = Query(None, alias="status"),
    kind: Optional[str] = Query(None),
    q_text: Optional[str] = Query(None, alias="q"),
    sort: str = Query("processed_at"),
    order: str = Query("desc"),
    cursor: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=100),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Cursor-paginated, searchable, filterable list of items in a sync run."""
    run = (
        db.query(SyncRun.id)
        .filter(SyncRun.id == run_id, SyncRun.user_id == current_user.id)
        .first()
    )
    if not run:
        raise HTTPException(status_code=404, detail="Sync run not found")

    query = db.query(SyncItem).filter(
        SyncItem.run_id == run_id,
        SyncItem.user_id == current_user.id,
    )
    if status_filter and status_filter != "all":
        query = query.filter(SyncItem.status == status_filter)
    if kind and kind != "all":
        query = query.filter(SyncItem.kind == kind)
    if q_text and q_text.strip():
        pattern = f"%{q_text.strip()}%"
        query = query.filter(SyncItem.name.ilike(pattern))

    is_asc = (order or "").lower() == "asc"

    # Keyset cursor on processed_at (default/primary infinite scroll) or stable tie-breaker offset token
    if sort == "processed_at":
        decoded = decode_keyset_cursor(cursor)
        if decoded:
            c_ts, c_id = decoded
            if is_asc:
                query = query.filter(
                    or_(
                        SyncItem.processed_at > c_ts,
                        and_(SyncItem.processed_at == c_ts, SyncItem.id > c_id),
                    )
                )
            else:
                query = query.filter(
                    or_(
                        SyncItem.processed_at < c_ts,
                        and_(SyncItem.processed_at == c_ts, SyncItem.id < c_id),
                    )
                )
        rows = (
            query.order_by(
                asc(SyncItem.processed_at) if is_asc else desc(SyncItem.processed_at),
                asc(SyncItem.id) if is_asc else desc(SyncItem.id),
            )
            .limit(limit + 1)
            .all()
        )
        has_more = len(rows) > limit
        page = rows[:limit]
        next_cursor = (
            encode_keyset_cursor(page[-1].processed_at, page[-1].id)
            if has_more and page
            else None
        )
    else:
        sort_col = SyncItem.size if sort == "size" else SyncItem.name
        offset = 0
        if cursor and cursor.startswith("off:"):
            try:
                offset = max(0, int(cursor.split(":", 1)[1]))
            except ValueError:
                offset = 0
        rows = (
            query.order_by(
                asc(sort_col) if is_asc else desc(sort_col),
                asc(SyncItem.id) if is_asc else desc(SyncItem.id),
            )
            .offset(offset)
            .limit(limit + 1)
            .all()
        )
        has_more = len(rows) > limit
        page = rows[:limit]
        next_cursor = f"off:{offset + limit}" if has_more else None

    # Enrich file folder_id for "Show in Drive" action in batch (single IN query)
    file_ids = [r.file_id for r in page if r.file_id]
    folder_map: Dict[str, Optional[str]] = {}
    if file_ids:
        for fid, folder_id in (
            db.query(FileModel.id, FileModel.folder_id)
            .filter(FileModel.id.in_(file_ids), FileModel.user_id == current_user.id)
            .all()
        ):
            folder_map[fid] = folder_id

    serialized = []
    for r in page:
        d = serialize_sync_item(r)
        d["folder_id"] = folder_map.get(r.file_id) if r.file_id else None
        serialized.append(d)

    return {
        "items": serialized,
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


@router.post("/retry")
async def retry_sync_items(
    req: SyncRetryRequest,
    background_tasks: BackgroundTasks,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Retries failed sync items (either specific item_ids or all failed items)."""
    q = db.query(SyncItem).filter(
        SyncItem.user_id == current_user.id,
        SyncItem.status == "failed",
    )
    if req.run_id:
        q = q.filter(SyncItem.run_id == req.run_id)
    if not req.all_failed:
        if not req.item_ids:
            raise HTTPException(status_code=400, detail="Provide item_ids or set all_failed=true")
        q = q.filter(SyncItem.id.in_(req.item_ids))

    items = q.all()
    if not items:
        return {"retried_count": 0, "triggered_sources": []}

    run_ids = {i.run_id for i in items}
    for it in items:
        it.status = "queued"
        it.error_code = None
        it.error_message = None
        it.processed_at = datetime.now(timezone.utc)
    db.commit()

    # Check if any affected run belongs to a Telegram ImportSource -> trigger incremental re-sync
    runs = db.query(SyncRun).filter(SyncRun.id.in_(run_ids)).all()
    source_ids = [r.source_id for r in runs if r.type == "import" and r.source_id]
    triggered: List[str] = []
    if source_ids:
        from app.services.import_manager import sync_channel_source
        sources = (
            db.query(ImportSource)
            .filter(ImportSource.id.in_(source_ids), ImportSource.user_id == current_user.id)
            .all()
        )
        for src in sources:
            triggered.append(src.id)
            background_tasks.add_task(sync_channel_source, current_user, src, None)

    return {"retried_count": len(items), "triggered_sources": triggered}


@router.post("/attention/skip")
def skip_attention_items(
    req: SyncSkipRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Marks failed attention items as skipped so they leave Needs attention."""
    q = db.query(SyncItem).filter(
        SyncItem.user_id == current_user.id,
        SyncItem.status == "failed",
    )
    if not req.all_attention:
        if not req.item_ids:
            raise HTTPException(status_code=400, detail="Provide item_ids or all_attention=true")
        q = q.filter(SyncItem.id.in_(req.item_ids))

    updated = q.update({"status": "skipped"}, synchronize_session=False)
    db.commit()
    return {"skipped_count": int(updated or 0)}


@router.post("/pause")
def pause_active_sync(
    req: SyncControlRequest = SyncControlRequest(),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Pauses active channel import jobs and marks active SyncRun paused."""
    from app.services.import_manager import _import_jobs, pause_import_job

    paused = 0
    for jid, info in list(_import_jobs.items()):
        if info.get("user_id") != current_user.id:
            continue
        if req.job_id and jid != req.job_id:
            continue
        if info.get("status") == "running" and pause_import_job(jid):
            paused += 1

    runs = (
        db.query(SyncRun)
        .filter(SyncRun.user_id == current_user.id, SyncRun.status == "running")
        .all()
    )
    for r in runs:
        if req.run_id and r.id != req.run_id:
            continue
        r.status = "paused"
    db.commit()
    return {"paused": paused > 0 or len(runs) > 0}


@router.post("/resume")
def resume_active_sync(
    req: SyncControlRequest = SyncControlRequest(),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Resumes paused channel import jobs and marks paused SyncRun running."""
    from app.services.import_manager import _import_jobs, resume_import_job

    resumed = 0
    for jid, info in list(_import_jobs.items()):
        if info.get("user_id") != current_user.id:
            continue
        if req.job_id and jid != req.job_id:
            continue
        if info.get("status") == "paused" and resume_import_job(jid):
            resumed += 1

    runs = (
        db.query(SyncRun)
        .filter(SyncRun.user_id == current_user.id, SyncRun.status == "paused")
        .all()
    )
    for r in runs:
        if req.run_id and r.id != req.run_id:
            continue
        r.status = "running"
    db.commit()
    return {"resumed": resumed > 0 or len(runs) > 0}


@router.post("/start")
async def start_sync_now(
    req: SyncStartRequest = SyncStartRequest(),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Triggers immediate sync across connected channel import sources (or one specified source)."""
    from app.services.import_manager import sync_channel_source

    q = db.query(ImportSource).filter(ImportSource.user_id == current_user.id)
    if req.source_id:
        q = q.filter(ImportSource.id == req.source_id)
    sources = q.all()
    if not sources:
        return {"started_sources": 0, "message": "No connected channel sources to sync"}

    for src in sources:
        asyncio.create_task(sync_channel_source(current_user, src, None))
    return {"started_sources": len(sources)}


@router.post("/device-run")
async def report_device_backup_run(
    req: DeviceRunReportRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Creates/updates a mobile device backup SyncRun and batch-inserts up to 500 SyncItems.
    Broadcasts throttled summary telemetry over SSE without per-file events.
    """
    now = datetime.now(timezone.utc)
    run: Optional[SyncRun] = None
    if req.run_id:
        run = (
            db.query(SyncRun)
            .filter(SyncRun.id == req.run_id, SyncRun.user_id == current_user.id)
            .first()
        )
    if not run:
        run = SyncRun(
            id=req.run_id or str(uuid.uuid4()),
            user_id=current_user.id,
            source=req.device_name,
            source_id=req.device_id,
            type="device",
            started_at=now,
            status=req.status,
            phase=req.phase,
        )
        db.add(run)

    run.source = req.device_name
    run.source_id = req.device_id
    run.status = req.status
    run.phase = "done" if req.status in ("completed", "failed", "cancelled") else req.phase
    run.total_count = req.total_count
    run.synced_count = req.synced_count
    run.photo_count = req.photo_count
    run.video_count = req.video_count
    run.document_count = req.document_count
    run.audio_count = req.audio_count
    run.other_count = req.other_count
    run.bytes_total = req.bytes_total
    run.failed_count = req.failed_count
    run.skipped_count = req.skipped_count
    run.items_per_s = req.items_per_s
    run.eta_seconds = req.eta_seconds
    run.error_summary = req.error_summary
    if req.status in ("completed", "failed", "cancelled") and run.finished_at is None:
        run.finished_at = now
    db.commit()
    db.refresh(run)

    if req.items:
        mappings = [
            {
                "run_id": run.id,
                "user_id": current_user.id,
                "file_id": it.file_id,
                "file_ref": it.file_ref,
                "name": it.name,
                "kind": it.kind,
                "size": it.size,
                "status": it.status,
                "error_code": it.error_code or (
                    classify_error_code(None, it.error_message) if it.status in ("failed", "skipped") else None
                ),
                "error_message": it.error_message,
                "processed_at": it.processed_at or now,
            }
            for it in req.items
        ]
        batch_insert_sync_items(mappings, db=db)

    payload = {
        "type": "sync.done" if req.status == "completed" else ("sync.failed" if req.status == "failed" else "sync.counts"),
        "run_id": run.id,
        "source": req.device_name,
        "source_id": req.device_id,
        "sync_type": "device",
        "phase": run.phase,
        "status": run.status,
        "total": run.total_count,
        "indexed": run.synced_count,
        "skipped": run.skipped_count,
        "failed": run.failed_count,
        "bytes_indexed": run.bytes_total,
        "items_per_s": run.items_per_s,
        "eta_seconds": run.eta_seconds,
    }
    await sse_manager.broadcast(current_user.id, payload["type"], payload)
    return serialize_sync_run(run)


@router.post("/prune")
def trigger_sync_prune(
    run_retention_days: Optional[int] = Query(None, ge=1, le=3650),
    item_retention_days: Optional[int] = Query(None, ge=1, le=3650),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Prunes old sync_items (>30d) and sync_runs (>90d)."""
    return prune_old_sync_history(
        run_retention_days=run_retention_days,
        item_retention_days=item_retention_days,
        db=db,
    )
