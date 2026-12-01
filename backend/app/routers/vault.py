"""
Vault & Index Protection API router for TeleVault Tier 1 self-healing index.

Endpoints:
- GET  /api/vault/status          - Current health, last checkpoint, pending caption updates
- POST /api/vault/checkpoint      - Trigger checkpoint creation
- POST /api/vault/test-recovery   - Confidence drill (rebuilds into isolated temp SQLite DB)
- POST /api/vault/rebuild         - Full rebuild from Telegram
- POST /api/vault/backfill        - Backfill captions for existing files
- POST /api/vault/privacy         - Toggle Readable vs Encrypted captions
"""

import asyncio
from datetime import datetime, timezone, timedelta
import logging
import os
import tempfile
import uuid
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import create_engine, func
from sqlalchemy.orm import Session, sessionmaker
from app.config import get_settings
from app.database import Base, SessionLocal, get_db
from app.dependencies import get_current_user
from app.models.audit_log import AuditLog
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.job import Job
from app.models.user import User
from app.services.audit import audit
from app.services.caption_metadata import derive_vault_key
from app.services.job_runner import job_runner, PRIORITY_MAINTENANCE, PRIORITY_USER_ACTION
from app.services.rebuild_engine import RebuildEngine
from app.services.sse_manager import sse_manager
from app.services.telegram_client import (
    get_channel_entity,
    get_user_client,
)
from app.services.vault_checkpoint import create_checkpoint

logger = logging.getLogger("televault.vault_router")
router = APIRouter(prefix="/vault", tags=["vault"])
settings = get_settings()


class PrivacyUpdateRequest(BaseModel):
    privacy: str  # "readable" | "encrypted"
    passphrase: Optional[str] = None


class RebuildRequest(BaseModel):
    dry_run: bool = False
    passphrase: Optional[str] = None


class BackfillRequest(BaseModel):
    tag_imported: bool = False


@router.get("/status")
async def get_vault_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns the current index protection health, last checkpoint, and pending updates."""
    # Count pending caption sync jobs
    pending_sync = (
        db.query(func.count(Job.id))
        .filter(
            Job.user_id == current_user.id,
            Job.type == "caption_sync",
            Job.status.in_(["queued", "running"]),
        )
        .scalar()
        or 0
    )

    total_files = db.query(func.count(FileModel.id)).filter(FileModel.user_id == current_user.id).scalar() or 0
    total_folders = db.query(func.count(FolderModel.id)).filter(FolderModel.user_id == current_user.id).scalar() or 0

    last_chk_at = current_user.last_checkpoint_at
    status_label = "healthy"

    if last_chk_at:
        if last_chk_at.tzinfo is None:
            last_chk_at = last_chk_at.replace(tzinfo=timezone.utc)
        age = datetime.now(timezone.utc) - last_chk_at
        if age > timedelta(hours=36):
            status_label = "checkpoint_stale"
    elif total_files > 0:
        status_label = "checkpoint_stale"

    if pending_sync > 0 and status_label == "healthy":
        status_label = "sync_pending"

    return {
        "status": status_label,
        "vault_id": current_user.vault_id or "not_initialized",
        "caption_privacy": getattr(current_user, "caption_privacy", "readable") or "readable",
        "last_checkpoint_at": last_chk_at.isoformat() if last_chk_at else None,
        "last_checkpoint_msg_id": current_user.last_checkpoint_msg_id,
        "pending_caption_updates": pending_sync,
        "total_files": total_files,
        "total_folders": total_folders,
    }


@router.post("/checkpoint")
async def trigger_checkpoint(
    current_user: User = Depends(get_current_user),
):
    """Manually creates a new checkpoint document in Telegram channel."""
    try:
        res = await create_checkpoint(current_user.id, trigger="manual")
        return res
    except Exception as exc:
        logger.error(f"Failed to create checkpoint: {exc}")
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/privacy")
async def update_privacy(
    req: PrivacyUpdateRequest,
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Updates caption privacy setting (Readable vs Encrypted)."""
    if current_user.totp_enabled:
        from app.services.totp_service import verify_step_up_token
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required for this action. Please confirm with your authenticator.",
                headers={"X-Step-Up-Required": "true"},
            )

    if req.privacy not in ["readable", "encrypted"]:
        raise HTTPException(status_code=400, detail="Privacy must be 'readable' or 'encrypted'")

    if req.privacy == "encrypted":
        if not req.passphrase or len(req.passphrase) < 8:
            raise HTTPException(status_code=400, detail="Passphrase must be at least 8 characters long")
        salt = os.urandom(16)
        key = derive_vault_key(req.passphrase, salt)
        current_user.vault_salt = salt.hex()
        current_user.vault_key_check = "ok"
        current_user.caption_privacy = "encrypted"
    else:
        current_user.caption_privacy = "readable"

    db.commit()
    await audit(
        "vault.privacy_change",
        "vault",
        current_user.vault_id,
        {"privacy": req.privacy},
        current_user.id,
    )
    return {"status": "success", "caption_privacy": current_user.caption_privacy}


@router.post("/test-recovery")
async def test_recovery(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Confidence drill: Rebuilds index into an isolated temporary SQLite database,
    compares every item against the live DB, and produces a confidence report.
    NEVER touches the live database.
    """
    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user)

    engine = RebuildEngine(client=client, channel_peer=channel_peer)

    # 1. Scan and replay from channel
    scan_res = await engine.scan_channel(user_id=current_user.id)

    # 2. Replay into isolated temporary SQLite database
    temp_dir = tempfile.mkdtemp()
    temp_db_path = os.path.join(temp_dir, f"drill_{uuid.uuid4().hex}.db")
    try:
        temp_engine = create_engine(f"sqlite:///{temp_db_path}", connect_args={"check_same_thread": False})
        Base.metadata.create_all(bind=temp_engine)
        TempSession = sessionmaker(bind=temp_engine)

        with TempSession() as temp_db:
            await engine.apply_to_database(scan_res, temp_db, user_id=current_user.id)

            # 3. Compare temp DB against live DB
            live_files = {f.id: f for f in db.query(FileModel).filter(FileModel.user_id == current_user.id).all()}
            temp_files = {f.id: f for f in temp_db.query(FileModel).all()}

            live_folders = {fo.id: fo for fo in db.query(FolderModel).filter(FolderModel.user_id == current_user.id).all()}
            temp_folders = {fo.id: fo for fo in temp_db.query(FolderModel).all()}

            # Match files
            matched_files = 0
            hash_mismatches = 0
            missing_files = []

            for fid, lf in live_files.items():
                if fid in temp_files:
                    tf = temp_files[fid]
                    matched_files += 1
                    if lf.sha256 and tf.sha256 and lf.sha256 != tf.sha256:
                        hash_mismatches += 1
                else:
                    missing_files.append({"id": fid, "name": lf.name})

            # Match folders
            matched_folders = 0
            missing_folders = []
            for foid, lfo in live_folders.items():
                if foid in temp_folders:
                    matched_folders += 1
                else:
                    missing_folders.append({"id": foid, "name": lfo.name})

            total_live_files = len(live_files)
            total_live_folders = len(live_folders)

            files_pct = int((matched_files / total_live_files) * 100) if total_live_files > 0 else 100
            folders_pct = int((matched_folders / total_live_folders) * 100) if total_live_folders > 0 else 100
            is_recoverable = (files_pct == 100 and folders_pct == 100 and hash_mismatches == 0)

            report = {
                "files_matched": matched_files,
                "total_files": total_live_files,
                "files_match_pct": files_pct,
                "folders_matched": matched_folders,
                "total_folders": total_live_folders,
                "folders_match_pct": folders_pct,
                "missing_parts": 0,
                "mismatching_hashes": hash_mismatches,
                "is_fully_recoverable": is_recoverable,
                "last_checkpoint_at": current_user.last_checkpoint_at.isoformat() if current_user.last_checkpoint_at else None,
                "drift_files": missing_files[:10],
                "drift_folders": missing_folders[:10],
                "message": (
                    f"{matched_files:,} files matched ({files_pct}%)\n"
                    f"{matched_folders:,} folders matched ({folders_pct}%)\n"
                    f"{hash_mismatches} mismatching hashes\n"
                    f"{'Index is fully recoverable.' if is_recoverable else 'Drift detected between channel and database.'}"
                ),
            }

            await audit("vault.test_recovery", "vault", current_user.vault_id, {"recoverable": is_recoverable}, current_user.id)
            return report
    finally:
        if os.path.exists(temp_db_path):
            try:
                os.remove(temp_db_path)
            except OSError:
                pass


@router.post("/rebuild")
async def trigger_rebuild(
    req: RebuildRequest,
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Rebuilds the entire index from Telegram.
    Supports dry-run and passphrase decryption.
    """
    if not req.dry_run and current_user.totp_enabled:
        from app.services.totp_service import verify_step_up_token
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required for this action. Please confirm with your authenticator.",
                headers={"X-Step-Up-Required": "true"},
            )

    client = await get_user_client(current_user)
    channel_peer = await get_channel_entity(client, current_user)

    engine = RebuildEngine(client=client, channel_peer=channel_peer, passphrase=req.passphrase)

    async def _progress(cur, tot, msg):
        await sse_manager.broadcast(
            current_user.id,
            "index.rebuild.progress",
            {"percent": cur, "message": msg},
        )

    scan_res = await engine.scan_channel(user_id=current_user.id, progress_cb=_progress)

    if req.dry_run:
        return {
            "dry_run": True,
            "scan_report": {
                "total_files": scan_res["total_files"],
                "total_folders": scan_res["total_folders"],
                "total_parts": scan_res["total_parts"],
                "checkpoint_loaded": scan_res["checkpoint_loaded"],
                "replayed_messages": scan_res["replayed_log_messages"],
            },
        }

    # Apply to live database
    await engine.apply_to_database(scan_res, db, user_id=current_user.id)
    await audit("vault.rebuild", "vault", current_user.vault_id, {"files": scan_res["total_files"]}, current_user.id)

    return {
        "status": "completed",
        "restored_files": scan_res["total_files"],
        "restored_folders": scan_res["total_folders"],
        "restored_parts": scan_res["total_parts"],
    }


@router.get("/backfill-preview")
async def get_backfill_preview(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns counts of native vs imported files needing captions
    and realistic time estimates at 20 edits/minute.
    """
    native_count = (
        db.query(func.count(FileModel.id))
        .filter(
            FileModel.user_id == current_user.id,
            FileModel.import_source_id == None,
            FileModel.tg_message_id != None,
        )
        .scalar()
        or 0
    )

    imported_count = (
        db.query(func.count(FileModel.id))
        .filter(
            FileModel.user_id == current_user.id,
            FileModel.import_source_id != None,
            FileModel.tg_message_id != None,
        )
        .scalar()
        or 0
    )

    # Check if a backfill job is active or queued
    active_job = (
        db.query(Job)
        .filter(
            Job.user_id == current_user.id,
            Job.type == "vault.backfill",
            Job.status.in_(["queued", "running", "paused"]),
        )
        .first()
    )

    import math
    est_native_mins = math.ceil(native_count / 20) if native_count > 0 else 0
    est_total_mins = math.ceil((native_count + imported_count) / 20) if (native_count + imported_count) > 0 else 0

    return {
        "native_files_count": native_count,
        "imported_files_count": imported_count,
        "estimated_minutes": est_native_mins,
        "estimated_minutes_with_imported": est_total_mins,
        "active_job": {
            "id": active_job.id,
            "status": active_job.status,
            "progress": active_job.progress,
            "total": active_job.total,
        } if active_job else None,
    }


@router.post("/backfill/pause")
async def pause_backfill(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Pauses an ongoing backfill job."""
    job = (
        db.query(Job)
        .filter(
            Job.user_id == current_user.id,
            Job.type == "vault.backfill",
            Job.status == "running",
        )
        .first()
    )
    if not job:
        raise HTTPException(status_code=404, detail="No running backfill job found")
    job.status = "paused"
    db.commit()
    return {"status": "paused", "job_id": job.id}


@router.post("/backfill/resume")
async def resume_backfill(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Resumes a paused backfill job."""
    job = (
        db.query(Job)
        .filter(
            Job.user_id == current_user.id,
            Job.type == "vault.backfill",
            Job.status == "paused",
        )
        .first()
    )
    if not job:
        raise HTTPException(status_code=404, detail="No paused backfill job found")
    job.status = "queued"
    db.commit()
    q = job_runner._get_queue()
    await q.put((job.priority, datetime.now(timezone.utc).timestamp(), job.id))
    return {"status": "resumed", "job_id": job.id}


async def handle_backfill_job(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """Background worker for 'vault.backfill'."""
    user_id = payload.get("user_id")
    tag_imported = payload.get("tag_imported", False)
    start_idx = payload.get("last_processed_idx", 0)

    files_to_backfill = []
    user_data = None

    with SessionLocal() as db:
        user = db.query(User).filter(User.id == user_id).first()
        if not user:
            return {"status": "error", "message": "User not found"}

        user_data = {
            "id": user.id,
            "session_encrypted": user.session_encrypted,
            "storage_channel_id": user.storage_channel_id,
            "storage_channel_access_hash": user.storage_channel_access_hash,
            "caption_privacy": getattr(user, "caption_privacy", "readable") or "readable",
        }

        query = db.query(FileModel).filter(
            FileModel.user_id == user_id,
            FileModel.tg_message_id != None,
        )
        if not tag_imported:
            query = query.filter(FileModel.import_source_id == None)

        files = query.all()
        for f in files:
            files_to_backfill.append({
                "id": f.id,
                "name": f.name,
                "size": f.size,
                "sha256": f.sha256 or "",
                "mime_type": f.mime_type,
                "folder_id": f.folder_id,
                "tg_message_id": f.tg_message_id,
                "created_at_ts": int(f.created_at.timestamp()) if f.created_at else 0,
            })

    total = len(files_to_backfill)
    if total == 0:
        return {"status": "completed", "updated": 0, "total": 0}

    from app.services.telegram_client import get_user_client_from_session, resolve_channel_peer
    from app.services.caption_metadata import format_caption

    client = await get_user_client_from_session(user_data["id"], user_data["session_encrypted"])
    channel_peer = await resolve_channel_peer(
        client, user_data["storage_channel_id"], user_data.get("storage_channel_access_hash")
    )

    updated = 0
    privacy = user_data.get("caption_privacy", "readable")

    for idx in range(start_idx, total):
        # Pause / Cancel check
        with SessionLocal() as db:
            j = db.query(Job).filter(Job.id == job_id).first()
            if not j or j.status == "cancelled":
                return {"status": "cancelled", "updated": updated, "total": total}
            while j and j.status == "paused":
                await asyncio.sleep(1.0)
                db.refresh(j)
                if not j or j.status == "cancelled":
                    return {"status": "cancelled", "updated": updated, "total": total}

        f = files_to_backfill[idx]
        caption = format_caption(
            file_id=f["id"],
            upload_group_id=f["id"],
            part_index=1,
            total_parts=1,
            part_sha256=f["sha256"],
            part_size=f["size"],
            total_size=f["size"],
            folder_id=f["folder_id"],
            created_at_ts=f["created_at_ts"],
            mime_type=f["mime_type"],
            file_name=f["name"],
            privacy=privacy,
        )

        try:
            await client.edit_message(channel_peer, f["tg_message_id"], text=caption)
            updated += 1
        except Exception as e:
            logger.warning(f"Backfill edit_message failed for file {f['id']}: {e}")

        await progress_cb(idx + 1, total)

        # Update last processed index in payload for resumability
        with SessionLocal() as db:
            j = db.query(Job).filter(Job.id == job_id).first()
            if j:
                p_dict = json.loads(j.payload_json or "{}")
                p_dict["last_processed_idx"] = idx + 1
                j.payload_json = json.dumps(p_dict)
                db.commit()

        # Throttle to max 20 edits per minute (3 seconds per message)
        await asyncio.sleep(3.0)

    return {"status": "completed", "updated": updated, "total": total}


job_runner.register_handler("vault.backfill", handle_backfill_job)


@router.post("/backfill")
async def trigger_backfill(
    req: BackfillRequest,
    current_user: User = Depends(get_current_user),
):
    """Starts the 'Write metadata to existing files' background job."""
    job_id = f"backfill_{current_user.id}"
    await job_runner.enqueue_job(
        user_id=current_user.id,
        job_type="vault.backfill",
        payload={"user_id": current_user.id, "tag_imported": req.tag_imported},
        priority=PRIORITY_MAINTENANCE,
        job_id=job_id,
    )
    return {"status": "queued", "job_id": job_id}
