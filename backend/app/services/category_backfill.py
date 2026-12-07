"""
Resumable category & subtype backfill job (Task P2).

Scans existing rows in batched isolated DB sessions (Rule 1), yielding between
batches so live user API traffic takes precedence, and broadcasts SSE progress.
"""

import asyncio
from datetime import datetime, timezone
import logging
from typing import Any, Dict, Optional

from app.database import SessionLocal
from app.models.file import File as FileModel
from app.services.metadata_cache import metadata_cache
from app.services.classifier import classify
from app.services.sse_manager import sse_manager

logger = logging.getLogger("televault.category_backfill")

_backfill_status: Dict[int, Dict[str, Any]] = {}
_backfill_tasks: Dict[int, asyncio.Task] = {}


def _naive_old_category(mime_type: Optional[str]) -> str:
    m = (mime_type or "").lower()
    if m.startswith("image/"):
        return "photo"
    if m.startswith("video/"):
        return "video"
    return "other"


def _telegram_hint_dict(file_row: FileModel) -> Optional[Dict[str, Any]]:
    """Reconstructs minimal attribute hints already stored on File rows."""
    if file_row.duration_seconds and file_row.width and file_row.height:
        return {
            "is_video": True,
            "duration_seconds": file_row.duration_seconds,
            "width": file_row.width,
            "height": file_row.height,
        }
    return None


def compute_backfill_dry_run(user_id: int, batch_size: int = 200) -> Dict[str, Any]:
    """
    Non-destructive dry-run computing how many files would change category/subtype
    when applying the canonical classifier vs current DB values.
    """
    total_scanned = 0
    changes_needed = 0
    transitions: Dict[str, int] = {}
    after_counts: Dict[str, int] = {}
    before_counts: Dict[str, int] = {}

    last_id = ""
    while True:
        with SessionLocal() as db:
            rows = (
                db.query(FileModel)
                .filter(
                    FileModel.user_id == user_id,
                    FileModel.deleted_at == None,
                    FileModel.id > last_id,
                )
                .order_by(FileModel.id.asc())
                .limit(batch_size)
                .all()
            )
            if not rows:
                break

            for f in rows:
                total_scanned += 1
                last_id = f.id
                old_cat = getattr(f, "category", None) or _naive_old_category(f.mime_type)
                old_sub = getattr(f, "subtype", None) or "other"
                # If row still sits at unmigrated default ("other", "other") on a non-other MIME, compare against naive old label for accurate move report
                baseline_cat = (
                    _naive_old_category(f.mime_type)
                    if old_cat == "other" and old_sub == "other"
                    else old_cat
                )
                before_counts[baseline_cat] = before_counts.get(baseline_cat, 0) + 1

                new_cat, new_sub = classify(
                    mime=f.mime_type,
                    filename=f.name,
                    telegram_attributes=_telegram_hint_dict(f),
                )
                after_counts[new_cat] = after_counts.get(new_cat, 0) + 1

                if new_cat != old_cat or new_sub != old_sub:
                    changes_needed += 1
                if new_cat != baseline_cat:
                    key = f"{baseline_cat} -> {new_cat}"
                    transitions[key] = transitions.get(key, 0) + 1

    human_summary = [
        f"{count} files will move from {pair.replace(' -> ', ' to ')}"
        for pair, count in sorted(transitions.items(), key=lambda kv: kv[1], reverse=True)
    ]

    return {
        "dry_run": True,
        "total_scanned": total_scanned,
        "changes_needed": changes_needed,
        "transitions": transitions,
        "summary": human_summary,
        "before_counts": before_counts,
        "after_counts": after_counts,
    }


async def run_category_backfill(user_id: int, batch_size: int = 200) -> Dict[str, Any]:
    """
    Resumable background category & subtype backfill in small DB batches.
    Low priority: yields control between batches so user traffic stays responsive.
    """
    _backfill_status[user_id] = {
        "status": "running",
        "scanned": 0,
        "updated": 0,
        "last_file_id": "",
        "started_at": datetime.now(timezone.utc).isoformat(),
        "completed_at": None,
        "error": None,
    }

    last_id = ""
    scanned = 0
    updated = 0

    try:
        while True:
            batch_updated = 0
            with SessionLocal() as db:
                rows = (
                    db.query(FileModel)
                    .filter(
                        FileModel.user_id == user_id,
                        FileModel.deleted_at == None,
                        FileModel.id > last_id,
                    )
                    .order_by(FileModel.id.asc())
                    .limit(batch_size)
                    .all()
                )
                if not rows:
                    break

                for f in rows:
                    scanned += 1
                    last_id = f.id
                    new_cat, new_sub = classify(
                        mime=f.mime_type,
                        filename=f.name,
                        telegram_attributes=_telegram_hint_dict(f),
                    )
                    if f.category != new_cat or f.subtype != new_sub:
                        f.category = new_cat
                        f.subtype = new_sub
                        batch_updated += 1
                        updated += 1

                if batch_updated > 0:
                    db.commit()

            _backfill_status[user_id].update({
                "scanned": scanned,
                "updated": updated,
                "last_file_id": last_id,
            })

            await sse_manager.broadcast(
                user_id,
                "categories.backfill.progress",
                {"scanned": scanned, "updated": updated, "last_file_id": last_id},
            )
            # Low priority yield so interactive requests run ahead of backfill
            await asyncio.sleep(0.02)

        metadata_cache.invalidate_user(user_id)
        _backfill_status[user_id].update({
            "status": "completed",
            "completed_at": datetime.now(timezone.utc).isoformat(),
        })
        await sse_manager.broadcast(
            user_id,
            "categories.backfill.completed",
            {"scanned": scanned, "updated": updated},
        )
        await sse_manager.broadcast(user_id, "storage.changed", {"reason": "category_backfill"})
        return _backfill_status[user_id]
    except Exception as exc:
        logger.exception("Category backfill failed for user %s", user_id)
        _backfill_status[user_id].update({
            "status": "failed",
            "error": str(exc),
        })
        return _backfill_status[user_id]


def start_backfill_task(user_id: int) -> Dict[str, Any]:
    existing = _backfill_tasks.get(user_id)
    if existing and not existing.done():
        return _backfill_status.get(user_id, {"status": "running"})

    _backfill_status[user_id] = {
        "status": "running",
        "scanned": 0,
        "updated": 0,
        "last_file_id": "",
    }
    _backfill_tasks[user_id] = asyncio.create_task(run_category_backfill(user_id))
    return _backfill_status[user_id]


def get_backfill_status(user_id: int) -> Dict[str, Any]:
    return _backfill_status.get(user_id, {"status": "idle", "scanned": 0, "updated": 0})
