"""
Caption sync service for TeleVault Tier 1 self-healing index.

Debounced background worker that synchronizes file mutations (renames, moves, trashes, restores)
to Telegram message captions using Telethon edit_message.
Follows:
- Zero DB sessions held across Telegram network calls.
- FloodWait backoff via JobRunner.
- Debounced by job_id keyed on file_id.
"""

import asyncio
from datetime import datetime, timezone
import logging
from typing import Any, Dict, List, Optional
from telethon.errors import FloodWaitError
from app.database import SessionLocal
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.user import User
from app.services.caption_metadata import format_caption
from app.services.job_runner import job_runner, PRIORITY_MAINTENANCE, PRIORITY_USER_ACTION
from app.services.telegram_client import (
    get_user_client,
    get_channel_entity,
    get_user_client_from_user_data,
    get_channel_entity_from_user_data,
)

logger = logging.getLogger("televault.caption_sync")


async def schedule_caption_sync(file_id: str, user_id: int, priority: int = PRIORITY_MAINTENANCE) -> str:
    """
    Enqueues a debounced caption sync job for the given file.
    """
    job_id = f"caption_sync_{file_id}"
    return await job_runner.enqueue_job(
        user_id=user_id,
        job_type="caption_sync",
        payload={"file_id": file_id},
        priority=priority,
        job_id=job_id,
    )


async def schedule_batch_caption_sync(file_ids: List[str], user_id: int, priority: int = PRIORITY_MAINTENANCE):
    """
    Enqueues caption sync jobs for multiple files.
    """
    for fid in file_ids:
        await schedule_caption_sync(fid, user_id, priority)


async def handle_caption_sync(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """
    Worker handler for job_type='caption_sync'.
    Executes in three phases:
      Phase A: Read file, parts, and user settings from DB in short session.
      Phase B: Connect to Telegram and edit message captions without DB session.
      Phase C: Return result dict.
    """
    file_id = payload.get("file_id")
    if not file_id:
        return {"status": "skipped", "reason": "No file_id provided"}

    # Phase A: Short DB read
    file_data = None
    parts_data = []
    user_data = None

    with SessionLocal() as db:
        file_rec = db.query(FileModel).filter(FileModel.id == file_id).first()
        if not file_rec:
            return {"status": "skipped", "reason": "File not found"}

        user_rec = db.query(User).filter(User.id == file_rec.user_id).first()
        if not user_rec:
            return {"status": "skipped", "reason": "User not found"}

        user_data = {
            "id": user_rec.id,
            "session_encrypted": user_rec.session_encrypted,
            "storage_channel_id": user_rec.storage_channel_id,
            "storage_channel_access_hash": user_rec.storage_channel_access_hash,
            "caption_privacy": getattr(user_rec, "caption_privacy", "readable") or "readable",
        }

        created_ts = int(file_rec.created_at.timestamp()) if file_rec.created_at else int(datetime.now(timezone.utc).timestamp())
        taken_ts = int(file_rec.taken_at.timestamp()) if file_rec.taken_at else None
        deleted_ts = int(file_rec.deleted_at.timestamp()) if file_rec.deleted_at else 0

        file_data = {
            "id": file_rec.id,
            "name": file_rec.name,
            "size": file_rec.size,
            "mime_type": file_rec.mime_type or "application/octet-stream",
            "sha256": file_rec.sha256 or "",
            "folder_id": file_rec.folder_id,
            "tg_message_id": file_rec.tg_message_id,
            "created_ts": created_ts,
            "taken_ts": taken_ts,
            "deleted_ts": deleted_ts,
        }

        # Check multi-part files
        parts = (
            db.query(FilePartModel)
            .filter(FilePartModel.file_id == file_id)
            .order_by(FilePartModel.part_index.asc())
            .all()
        )
        for p in parts:
            parts_data.append({
                "part_index": p.part_index,
                "tg_message_id": p.tg_message_id,
                "part_size": p.part_size,
                "part_sha256": p.part_sha256,
            })

    # Phase B: Telegram API I/O without DB session
    client = await get_user_client_from_user_data(user_data)
    channel_peer = await get_channel_entity_from_user_data(client, user_data)

    upload_group_id = file_data["id"]  # Use stable file UUID as group id
    privacy = user_data.get("caption_privacy", "readable")

    edited_msg_ids = []

    if parts_data:
        total_parts = len(parts_data)
        for idx, part in enumerate(parts_data):
            part_caption = format_caption(
                file_id=file_data["id"],
                upload_group_id=upload_group_id,
                part_index=part["part_index"] + 1,
                total_parts=total_parts,
                part_sha256=part["part_sha256"],
                part_size=part["part_size"],
                total_size=file_data["size"],
                folder_id=file_data["folder_id"],
                created_at_ts=file_data["created_ts"],
                taken_at_ts=file_data["taken_ts"],
                mime_type=file_data["mime_type"],
                encryption_flag=0,
                deleted_at_ts=file_data["deleted_ts"],
                file_name=file_data["name"],
                privacy=privacy,
            )
            msg_id = part["tg_message_id"]
            if msg_id:
                try:
                    await client.edit_message(channel_peer, msg_id, text=part_caption)
                    edited_msg_ids.append(msg_id)
                except Exception as exc:
                    logger.warning(f"Failed to edit message {msg_id} for part {idx}: {exc}")
                    if isinstance(exc, FloodWaitError):
                        raise exc

            await progress_cb(idx + 1, total_parts)
    else:
        # Single-part file
        msg_id = file_data["tg_message_id"]
        if msg_id:
            caption = format_caption(
                file_id=file_data["id"],
                upload_group_id=upload_group_id,
                part_index=1,
                total_parts=1,
                part_sha256=file_data["sha256"],
                part_size=file_data["size"],
                total_size=file_data["size"],
                folder_id=file_data["folder_id"],
                created_at_ts=file_data["created_ts"],
                taken_at_ts=file_data["taken_ts"],
                mime_type=file_data["mime_type"],
                encryption_flag=0,
                deleted_at_ts=file_data["deleted_ts"],
                file_name=file_data["name"],
                privacy=privacy,
            )
            await client.edit_message(channel_peer, msg_id, text=caption)
            edited_msg_ids.append(msg_id)
            await progress_cb(1, 1)

    return {"status": "completed", "file_id": file_id, "edited_messages": edited_msg_ids}


async def get_user_client_from_user_data(user_data: dict):
    from app.services.telegram_client import get_user_client_from_session
    return await get_user_client_from_session(user_data["id"], user_data["session_encrypted"])


async def get_channel_entity_from_user_data(client, user_data: dict):
    from app.services.telegram_client import resolve_channel_peer
    return await resolve_channel_peer(
        client,
        user_data["storage_channel_id"],
        user_data.get("storage_channel_access_hash"),
    )


# Register handler with job_runner
job_runner.register_handler("caption_sync", handle_caption_sync)
