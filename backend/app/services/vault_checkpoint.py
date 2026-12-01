"""
Vault Checkpoint Service for TeleVault Tier 1 self-healing index.

Creates and manages compressed JSON index checkpoints:
- Pinned vault marker message: "TeleVault vault <vault_id> schema 1"
- Checkpoint document: "televault-index-<n>.json.gz" with folders, files, parts, settings, high_water_message_id
- Keeps the last 5 checkpoints; deletes older checkpoint messages
- Follows the three-phase rule (zero DB sessions held across Telegram or compression I/O)
"""

import asyncio
from datetime import datetime, timezone, timedelta
import gzip
import json
import logging
import os
import tempfile
import uuid
from typing import Any, Dict, List, Optional, Tuple
from app.database import SessionLocal
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.services.audit import audit
from app.services.job_runner import job_runner, PRIORITY_MAINTENANCE
from app.services.sse_manager import sse_manager
from app.services.telegram_client import (
    get_channel_entity_from_user_data,
    get_user_client_from_user_data,
)

logger = logging.getLogger("televault.vault_checkpoint")

CHECKPOINT_RETENTION_COUNT = 5


async def ensure_vault_marker(client, channel_peer, vault_id: str) -> int:
    """
    Ensures the pinned root marker 'TeleVault vault <vault_id> schema 1' exists in the channel.
    Returns the message ID of the pinned marker.
    """
    marker_text = f"TeleVault vault {vault_id} schema 1"

    # Search pinned messages or recent messages for marker
    try:
        chat = await client.get_entity(channel_peer)
        # Check pinned messages if supported
        async for msg in client.iter_messages(chat, limit=20):
            if msg.text and msg.text.strip().startswith("TeleVault vault ") and "schema 1" in msg.text:
                logger.info(f"Found existing vault marker message id={msg.id}")
                return msg.id
    except Exception as e:
        logger.debug(f"Could not scan existing pinned marker: {e}")

    # Send marker message and pin it
    msg = await client.send_message(channel_peer, marker_text)
    try:
        await client.pin_message(channel_peer, msg.id, notify=False)
    except Exception as e:
        logger.warning(f"Could not pin vault marker message {msg.id}: {e}")

    logger.info(f"Created and pinned new vault marker id={msg.id}")
    return msg.id


async def create_checkpoint(user_id: int, trigger: str = "manual") -> Dict[str, Any]:
    """
    Builds and posts a televault-index-<n>.json.gz checkpoint document to Telegram.
    Follows three-phase rule:
      Phase A: Short DB read of all folders, files, parts, settings
      Phase B: Gzip compression and Telegram upload + older checkpoints cleanup
      Phase C: Short DB write to record checkpoint info and fire SSE event
    """
    # -------------------------------------------------------------
    # Phase A: Short DB read
    # -------------------------------------------------------------
    with SessionLocal() as db:
        user = db.query(User).filter(User.id == user_id).first()
        if not user:
            raise ValueError(f"User {user_id} not found")

        if not user.vault_id:
            user.vault_id = str(uuid.uuid4())
            db.commit()
            db.refresh(user)

        user_vault_id = user.vault_id
        channel_id = user.storage_channel_id
        channel_hash = user.storage_channel_access_hash
        session_encrypted = user.session_encrypted
        privacy = getattr(user, "caption_privacy", "readable") or "readable"

        user_data = {
            "id": user.id,
            "session_encrypted": session_encrypted,
            "storage_channel_id": channel_id,
            "storage_channel_access_hash": channel_hash,
        }

        # Collect folders
        folders = db.query(FolderModel).filter(FolderModel.user_id == user_id).all()
        folders_data = [
            {
                "id": fo.id,
                "name": fo.name,
                "parent_id": fo.parent_id,
                "created_at": fo.created_at.isoformat() if fo.created_at else None,
                "updated_at": fo.updated_at.isoformat() if fo.updated_at else None,
                "deleted_at": fo.deleted_at.isoformat() if fo.deleted_at else None,
            }
            for fo in folders
        ]

        # Collect files
        files = db.query(FileModel).filter(FileModel.user_id == user_id).all()
        files_data = []
        max_msg_id = 0

        for f in files:
            msg_id = f.tg_message_id or 0
            if msg_id > max_msg_id:
                max_msg_id = msg_id

            files_data.append({
                "id": f.id,
                "name": f.name,
                "mime_type": f.mime_type or "application/octet-stream",
                "size": f.size,
                "sha256": f.sha256,
                "folder_id": f.folder_id,
                "tg_message_id": f.tg_message_id,
                "created_at": f.created_at.isoformat() if f.created_at else None,
                "taken_at": f.taken_at.isoformat() if f.taken_at else None,
                "deleted_at": f.deleted_at.isoformat() if f.deleted_at else None,
                "is_favourite": getattr(f, "is_favourite", False) or False,
                "custom_metadata": getattr(f, "custom_metadata", None),
            })

        # Collect file parts
        parts = (
            db.query(FilePartModel)
            .join(FileModel, FileModel.id == FilePartModel.file_id)
            .filter(FileModel.user_id == user_id)
            .all()
        )
        parts_data = []
        for p in parts:
            p_msg_id = p.tg_message_id or 0
            if p_msg_id > max_msg_id:
                max_msg_id = p_msg_id

            parts_data.append({
                "id": p.id,
                "file_id": p.file_id,
                "part_index": p.part_index,
                "tg_message_id": p.tg_message_id,
                "part_size": p.part_size,
                "part_sha256": p.part_sha256,
            })

    # -------------------------------------------------------------
    # Phase B: Compression & Telegram I/O (No DB session held)
    # -------------------------------------------------------------
    client = await get_user_client_from_user_data(user_data)
    channel_peer = await get_channel_entity_from_user_data(client, user_data)

    # Ensure pinned marker exists
    await ensure_vault_marker(client, channel_peer, user_vault_id)

    checkpoint_seq = int(datetime.now(timezone.utc).timestamp())
    now_iso = datetime.now(timezone.utc).isoformat()

    checkpoint_dict = {
        "vault_id": user_vault_id,
        "schema_version": 1,
        "sequence": checkpoint_seq,
        "created_at": now_iso,
        "high_water_message_id": max_msg_id,
        "total_files": len(files_data),
        "total_folders": len(folders_data),
        "total_parts": len(parts_data),
        "settings": {
            "caption_privacy": privacy,
        },
        "folders": folders_data,
        "files": files_data,
        "parts": parts_data,
    }

    gz_bytes = gzip.compress(
        json.dumps(checkpoint_dict, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    )

    doc_filename = f"televault-index-{checkpoint_seq}.json.gz"
    caption = f"TeleVault checkpoint {checkpoint_seq} high_water_message_id={max_msg_id}"

    # Write to temp file for upload
    temp_dir = tempfile.gettempdir()
    temp_gz_path = os.path.join(temp_dir, doc_filename)
    try:
        with open(temp_gz_path, "wb") as f_out:
            f_out.write(gz_bytes)

        # Send document to Telegram
        msg = await client.send_file(
            channel_peer,
            temp_gz_path,
            force_document=True,
            caption=caption,
        )
        new_checkpoint_msg_id = msg.id
        logger.info(f"Uploaded checkpoint {checkpoint_seq} as message id={new_checkpoint_msg_id}")
    finally:
        if os.path.exists(temp_gz_path):
            try:
                os.remove(temp_gz_path)
            except OSError:
                pass

    # Retention: Find and delete older checkpoint messages beyond CHECKPOINT_RETENTION_COUNT
    try:
        existing_checkpoints: List[Tuple[int, int]] = []  # (message_id, date)
        async for chk_msg in client.iter_messages(channel_peer, limit=50):
            if chk_msg.file and (chk_msg.file.name or "").startswith("televault-index-") and (chk_msg.file.name or "").endswith(".json.gz"):
                existing_checkpoints.append((chk_msg.id, int(chk_msg.date.timestamp())))
            elif chk_msg.text and chk_msg.text.startswith("TeleVault checkpoint "):
                existing_checkpoints.append((chk_msg.id, int(chk_msg.date.timestamp())))

        # Sort newest first
        existing_checkpoints.sort(key=lambda x: x[1], reverse=True)
        if len(existing_checkpoints) > CHECKPOINT_RETENTION_COUNT:
            to_delete = [mid for mid, _ in existing_checkpoints[CHECKPOINT_RETENTION_COUNT:]]
            logger.info(f"Deleting {len(to_delete)} older checkpoint messages from Telegram: {to_delete}")
            await client.delete_messages(channel_peer, to_delete)

        # Cleanup covered TV1F and TV1X folder/deletion log messages older than max_msg_id
        covered_log_msg_ids = []
        async for log_m in client.iter_messages(channel_peer, limit=200):
            if log_m.id <= max_msg_id and log_m.text:
                if log_m.text.startswith("TV1F ") or log_m.text.startswith("TV1X "):
                    covered_log_msg_ids.append(log_m.id)
        if covered_log_msg_ids:
            logger.info(f"Purging {len(covered_log_msg_ids)} covered TV1F/TV1X messages: {covered_log_msg_ids}")
            await client.delete_messages(channel_peer, covered_log_msg_ids)
    except Exception as exc:
        logger.warning(f"Error during checkpoint retention cleanup: {exc}")

    # -------------------------------------------------------------
    # Phase C: Short DB write & SSE broadcast
    # -------------------------------------------------------------
    with SessionLocal() as db:
        u = db.query(User).filter(User.id == user_id).first()
        if u:
            u.last_checkpoint_at = datetime.now(timezone.utc)
            u.last_checkpoint_msg_id = new_checkpoint_msg_id
            db.commit()

    # Notify frontend via SSE
    await sse_manager.broadcast(
        user_id,
        "index.checkpoint",
        {
            "sequence": checkpoint_seq,
            "message_id": new_checkpoint_msg_id,
            "high_water_message_id": max_msg_id,
            "files_count": len(files_data),
            "folders_count": len(folders_data),
            "parts_count": len(parts_data),
            "timestamp": now_iso,
            "trigger": trigger,
        },
    )

    # Record audit log
    await audit(
        event_type="vault.checkpoint",
        target_type="vault",
        target_id=user_vault_id,
        details={
            "sequence": checkpoint_seq,
            "message_id": new_checkpoint_msg_id,
            "high_water_message_id": max_msg_id,
            "trigger": trigger,
        },
        user_id=user_id,
    )

    return {
        "status": "success",
        "sequence": checkpoint_seq,
        "message_id": new_checkpoint_msg_id,
        "high_water_message_id": max_msg_id,
        "total_files": len(files_data),
        "total_folders": len(folders_data),
        "total_parts": len(parts_data),
        "size_bytes": len(gz_bytes),
        "created_at": now_iso,
    }


async def schedule_auto_checkpoint(user_id: int, reason: str = "folder_change", delay_seconds: int = 30):
    """
    Schedules an automated checkpoint with debouncing (e.g. 30s after folder mutations).
    Updates next_run_at if already queued.
    """
    job_id = f"auto_checkpoint_{user_id}"
    next_run = datetime.now(timezone.utc) + timedelta(seconds=delay_seconds)

    with SessionLocal() as db:
        from app.models.job import Job
        job = db.query(Job).filter(Job.id == job_id).first()
        if job and job.status == "queued":
            job.next_run_at = next_run
            job.payload_json = json.dumps({"user_id": user_id, "trigger": reason})
            db.commit()
            return job_id

    return await job_runner.enqueue_job(
        user_id=user_id,
        job_type="vault.checkpoint",
        payload={"user_id": user_id, "trigger": reason},
        priority=PRIORITY_MAINTENANCE,
        job_id=job_id,
    )


async def check_periodic_checkpoints():
    """
    Background routine checking for users whose checkpoint is > 24 hours old.
    Triggered daily or during scheduler sweeps.
    """
    try:
        with SessionLocal() as db:
            now = datetime.now(timezone.utc)
            stale_users = (
                db.query(User)
                .filter(
                    User.storage_channel_id != None,
                )
                .all()
            )
            for u in stale_users:
                last_chk = u.last_checkpoint_at
                if last_chk and last_chk.tzinfo is None:
                    last_chk = last_chk.replace(tzinfo=timezone.utc)
                if not last_chk or (now - last_chk) >= timedelta(hours=24):
                    logger.info(f"Scheduling daily checkpoint for user {u.id} (last was {last_chk})")
                    await schedule_auto_checkpoint(u.id, reason="daily_schedule", delay_seconds=5)
    except Exception as exc:
        logger.error(f"Error in periodic checkpoint sweep: {exc}")


async def handle_checkpoint_job(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """Handler for job_type='vault.checkpoint' in job_runner."""
    user_id = payload.get("user_id")
    trigger = payload.get("trigger", "manual")
    await progress_cb(10, 100)
    res = await create_checkpoint(user_id=user_id, trigger=trigger)
    await progress_cb(100, 100)
    return res


# Register handler with job_runner
job_runner.register_handler("vault.checkpoint", handle_checkpoint_job)
