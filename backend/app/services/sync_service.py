import asyncio
import base64
from datetime import datetime, timedelta, timezone
import json
import logging
from typing import Any, Dict, Iterable, List, Optional, Tuple
import uuid

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import SessionLocal
from app.models.sync import SyncItem, SyncRun

logger = logging.getLogger("televault.sync_service")

ERROR_GROUP_LABELS = {
    "no_permission": "No permission",
    "file_too_large": "File too large",
    "telegram_wait": "Telegram wait",
    "network": "Network",
    "other": "Other",
}

DEFAULT_BATCH_SIZE = 400  # 300-500 rows per transaction


def ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def classify_error_code(error_code: Optional[str] = None, error_message: Optional[str] = None) -> str:
    """Normalizes raw exception strings or error codes into canonical attention groups."""
    raw = f"{error_code or ''} {error_message or ''}".lower()
    if any(k in raw for k in ("permission", "eacces", "read_media", "denied", "forbidden", "403")):
        return "no_permission"
    if any(k in raw for k in ("too large", "max_file_size", "size limit", "413", "2gb", "exceeds")):
        return "file_too_large"
    if any(k in raw for k in ("flood", "wait", "429", "rate limit", "telegram")):
        return "telegram_wait"
    if any(k in raw for k in ("network", "timeout", "timed out", "connection", "offline", "dns", "socket", "502", "503", "504")):
        return "network"
    return "other"


def encode_keyset_cursor(ts: Optional[datetime], item_id: str) -> str:
    iso = ensure_utc(ts).isoformat() if ts else ""
    payload = json.dumps({"ts": iso, "id": item_id}).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def decode_keyset_cursor(cursor: Optional[str]) -> Optional[Tuple[datetime, str]]:
    if not cursor:
        return None
    try:
        raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
        data = json.loads(raw)
        ts = datetime.fromisoformat(data["ts"]) if data.get("ts") else datetime.min.replace(tzinfo=timezone.utc)
        if ts.tzinfo is None:
            ts = ts.replace(tzinfo=timezone.utc)
        return ts, str(data.get("id", ""))
    except Exception:
        return None


def batch_insert_sync_items(
    items: Iterable[Dict[str, Any]],
    batch_size: int = DEFAULT_BATCH_SIZE,
    db: Optional[Session] = None,
) -> int:
    """
    Inserts sync_items rows in batches of 300-500 rows.
    Opens and commits short isolated DB sessions when db is None.
    """
    clamped_batch = max(300, min(500, int(batch_size or DEFAULT_BATCH_SIZE)))
    total_inserted = 0
    chunk: List[Dict[str, Any]] = []

    def _flush(mappings: List[Dict[str, Any]]) -> None:
        nonlocal total_inserted
        if not mappings:
            return
        now = datetime.now(timezone.utc)
        normalized: List[Dict[str, Any]] = []
        for m in mappings:
            status = m.get("status", "synced")
            err_msg = m.get("error_message")
            err_code = m.get("error_code")
            if status in ("failed", "skipped") and not err_code:
                err_code = classify_error_code(None, err_msg)
            normalized.append({
                "id": m.get("id") or str(uuid.uuid4()),
                "run_id": m["run_id"],
                "user_id": m["user_id"],
                "file_id": m.get("file_id"),
                "file_ref": (m.get("file_ref") or "")[:255] or None,
                "name": (m.get("name") or "Untitled")[:255],
                "kind": m.get("kind") or "other",
                "size": int(m.get("size") or 0),
                "status": status,
                "error_code": err_code,
                "error_message": err_msg,
                "processed_at": m.get("processed_at") or now,
            })

        if db is not None:
            db.execute(SyncItem.__table__.insert(), normalized)
            db.commit()
        else:
            with SessionLocal() as s_db:
                s_db.execute(SyncItem.__table__.insert(), normalized)
                s_db.commit()
        total_inserted += len(normalized)

    for item in items:
        chunk.append(item)
        if len(chunk) >= clamped_batch:
            _flush(chunk)
            chunk.clear()

    if chunk:
        _flush(chunk)
        chunk.clear()

    return total_inserted


def serialize_sync_run(run: SyncRun) -> Dict[str, Any]:
    started = ensure_utc(run.started_at)
    finished = ensure_utc(run.finished_at)
    duration_sec: Optional[int] = None
    if started and finished:
        duration_sec = max(0, int((finished - started).total_seconds()))
    return {
        "id": run.id,
        "source": run.source,
        "source_id": run.source_id,
        "type": run.type,
        "job_id": run.job_id,
        "started_at": started.isoformat() if started else None,
        "finished_at": finished.isoformat() if finished else None,
        "status": run.status,
        "phase": run.phase,
        "total_count": int(run.total_count or 0),
        "synced_count": int(run.synced_count or 0),
        "photo_count": int(run.photo_count or 0),
        "video_count": int(run.video_count or 0),
        "document_count": int(run.document_count or 0),
        "audio_count": int(run.audio_count or 0),
        "other_count": int(run.other_count or 0),
        "bytes_total": int(run.bytes_total or 0),
        "failed_count": int(run.failed_count or 0),
        "skipped_count": int(run.skipped_count or 0),
        "items_per_s": float(run.items_per_s or 0.0),
        "eta_seconds": float(run.eta_seconds) if run.eta_seconds is not None else None,
        "duration_seconds": duration_sec,
        "error_summary": run.error_summary,
    }


def serialize_sync_item(item: SyncItem) -> Dict[str, Any]:
    ts = ensure_utc(item.processed_at)
    return {
        "id": item.id,
        "run_id": item.run_id,
        "file_id": item.file_id,
        "file_ref": item.file_ref,
        "name": item.name,
        "kind": item.kind,
        "size": int(item.size or 0),
        "status": item.status,
        "error_code": item.error_code or ("other" if item.status in ("failed", "skipped") else None),
        "error_label": ERROR_GROUP_LABELS.get(item.error_code or "other", "Other")
        if item.status in ("failed", "skipped")
        else None,
        "error_message": item.error_message,
        "processed_at": ts.isoformat() if ts else None,
    }


def prune_old_sync_history(
    run_retention_days: Optional[int] = None,
    item_retention_days: Optional[int] = None,
    db: Optional[Session] = None,
    chunk_size: int = 1000,
) -> Dict[str, int]:
    """
    Prunes per-file sync_items older than item_retention_days (default 30)
    and sync_runs older than run_retention_days (default 90).
    """
    settings = get_settings()
    run_days = settings.SYNC_RUN_RETENTION_DAYS if run_retention_days is None else run_retention_days
    item_days = settings.SYNC_ITEM_RETENTION_DAYS if item_retention_days is None else item_retention_days

    now = datetime.now(timezone.utc)
    item_cutoff = now - timedelta(days=max(1, int(item_days)))
    run_cutoff = now - timedelta(days=max(1, int(run_days)))

    deleted_items = 0
    deleted_runs = 0

    def _run_prune(s: Session) -> None:
        nonlocal deleted_items, deleted_runs
        # Delete old items in bounded batches to avoid long SQLite locks
        while True:
            old_item_ids = [
                r[0]
                for r in s.query(SyncItem.id)
                .filter(SyncItem.processed_at < item_cutoff)
                .limit(chunk_size)
                .all()
            ]
            if not old_item_ids:
                break
            deleted = (
                s.query(SyncItem)
                .filter(SyncItem.id.in_(old_item_ids))
                .delete(synchronize_session=False)
            )
            s.commit()
            deleted_items += int(deleted or 0)
            if len(old_item_ids) < chunk_size:
                break

        old_run_ids = [
            r[0]
            for r in s.query(SyncRun.id)
            .filter(
                SyncRun.started_at < run_cutoff,
                SyncRun.status.in_(["completed", "failed", "cancelled"]),
            )
            .all()
        ]
        if old_run_ids:
            deleted_items += int(
                s.query(SyncItem)
                .filter(SyncItem.run_id.in_(old_run_ids))
                .delete(synchronize_session=False)
                or 0
            )
            deleted_runs += int(
                s.query(SyncRun)
                .filter(SyncRun.id.in_(old_run_ids))
                .delete(synchronize_session=False)
                or 0
            )
            s.commit()

    if db is not None:
        _run_prune(db)
    else:
        with SessionLocal() as session:
            _run_prune(session)

    if deleted_items or deleted_runs:
        logger.info("Pruned sync history: %s items, %s runs", deleted_items, deleted_runs)
    return {"deleted_items": deleted_items, "deleted_runs": deleted_runs}


async def sync_history_pruner_loop(interval_seconds: float = 3600.0) -> None:
    """Low-priority background pruning loop started at app lifespan."""
    await asyncio.sleep(15.0)
    while True:
        try:
            await asyncio.to_thread(prune_old_sync_history)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("Sync history prune cycle error: %s", exc)
        await asyncio.sleep(interval_seconds)
