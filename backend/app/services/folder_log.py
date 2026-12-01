"""
Folder Event Log Service for TeleVault Tier 1 self-healing index.

Posts small text messages to the storage channel to log folder operations and permanent file deletes:
- "TV1F {json}" for folder create/rename/move/delete
- "TV1X {json}" for permanent file deletion

These log messages allow the rebuilder to recover folders and file deletions
that occurred after the latest checkpoint (or when no checkpoint exists yet).
Older TV1F/TV1X messages are cleaned up automatically when a newer checkpoint covers them.
"""

from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, Optional
from app.database import SessionLocal
from app.models.user import User
from app.services.job_runner import job_runner, PRIORITY_USER_ACTION
from app.services.telegram_client import get_user_client_from_user_data, get_channel_entity_from_user_data

logger = logging.getLogger("televault.folder_log")


async def log_folder_event(
    user_id: int,
    op: str,
    folder_id: str,
    name: Optional[str] = None,
    parent_id: Optional[str] = None,
) -> str:
    """
    Enqueues a job to post a TV1F event message to Telegram.
    op can be: 'create', 'rename', 'move', 'delete'.
    """
    payload = {
        "user_id": user_id,
        "type": "TV1F",
        "data": {
            "v": 1,
            "op": op,
            "id": str(folder_id),
            "name": name,
            "parent_id": str(parent_id) if parent_id else None,
            "ts": int(datetime.now(timezone.utc).timestamp()),
        },
    }
    return await job_runner.enqueue_job(
        user_id=user_id,
        job_type="channel_log.post",
        payload=payload,
        priority=PRIORITY_USER_ACTION,
    )


async def log_file_hard_delete(user_id: int, file_id: str) -> str:
    """
    Enqueues a job to post a TV1X permanent file delete message to Telegram.
    """
    payload = {
        "user_id": user_id,
        "type": "TV1X",
        "data": {
            "v": 1,
            "op": "hard_delete",
            "id": str(file_id),
            "ts": int(datetime.now(timezone.utc).timestamp()),
        },
    }
    return await job_runner.enqueue_job(
        user_id=user_id,
        job_type="channel_log.post",
        payload=payload,
        priority=PRIORITY_USER_ACTION,
    )


async def handle_channel_log_job(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """
    JobRunner handler for 'channel_log.post'.
    Posts TV1F or TV1X text message to Telegram channel without holding a DB session.
    """
    user_id = payload.get("user_id")
    log_type = payload.get("type", "TV1F")
    data = payload.get("data", {})

    compact_json = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    message_text = f"{log_type} {compact_json}"

    user_data = None
    with SessionLocal() as db:
        user = db.query(User).filter(User.id == user_id).first()
        if not user or not user.storage_channel_id:
            return {"status": "skipped", "reason": "No user or storage channel"}
        user_data = {
            "id": user.id,
            "session_encrypted": user.session_encrypted,
            "storage_channel_id": user.storage_channel_id,
            "storage_channel_access_hash": user.storage_channel_access_hash,
        }

    client = await get_user_client_from_user_data(user_data)
    channel_peer = await get_channel_entity_from_user_data(client, user_data)

    msg = await client.send_message(channel_peer, message_text)
    logger.info(f"Posted {log_type} log message id={msg.id} for {data.get('op')}")
    await progress_cb(1, 1)

    return {"status": "posted", "message_id": msg.id, "type": log_type}


job_runner.register_handler("channel_log.post", handle_channel_log_job)
