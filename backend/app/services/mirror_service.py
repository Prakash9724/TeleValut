"""
Mirror Service for TeleVault Tier 1 Feature T1-3 (Redundant Copies).

Handles:
- Storage layout: content-addressed parts (files/<sha256[:2]>/<sha256>),
  file manifests (manifests/<file_id>.json), and index checkpoints (index/checkpoint_<seq>.json.gz)
- Rule 1: Zero DB sessions across Telegram, disk, or network I/O
- Rule 2: JobRunner background tasks (mirror.scan, mirror.copy, mirror.verify, mirror.prune) at PRIORITY_MAINTENANCE
- Rule 3: Exact real-time SSE progress events (mirror.progress, mirror.failed, mirror.completed)
- Rule 5: Secrets encrypted at rest and redacted in logs and APIs
- Client-side encryption for non-Telegram targets
- Single-part and full-library disaster recovery restore
"""

import asyncio
from datetime import datetime, timedelta, timezone
import json
import logging
import os
import tempfile
import time
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from app.config import get_settings
import app.database as database
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.mirror import MirrorItem, MirrorTarget
from app.models.user import User
from app.services.audit import audit
from app.services.crypto import decrypt_session, encrypt_session
from app.services.download_manager import DownloadPriority
from app.services.job_runner import (
    JobRunner,
    PRIORITY_MAINTENANCE,
    job_runner,
)
from app.services.mirror.base import MirrorTarget as BaseMirrorTarget
from app.services.mirror.encryption import (
    decrypt_stream,
    encrypt_stream,
    generate_encryption_metadata,
    verify_encryption_metadata,
)
from app.services.mirror.local import LocalFolderTarget
from app.services.mirror.s3 import S3CompatibleTarget
from app.services.mirror.telegram import TelegramChannelTarget
from app.services.sse_manager import sse_manager
from app.services.telegram_client import (
    get_channel_entity_from_user_data,
    get_user_client_from_session,
    get_user_client_from_user_data,
    resolve_channel_peer,
    run_with_floodwait,
    upload_file_as_document,
)

logger = logging.getLogger("televault.mirror_service")
settings = get_settings()


# =====================================================================
# Object Key & Manifest Helpers
# =====================================================================

def get_part_object_key(sha256: str) -> str:
    """Returns content-addressed storage key for a file part."""
    clean = sha256.lower().strip()
    return f"files/{clean[:2]}/{clean}"


def get_manifest_object_key(file_id: str) -> str:
    """Returns storage key for a file manifest."""
    return f"manifests/{file_id}.json"


def get_checkpoint_object_key(sequence: int) -> str:
    """Returns storage key for an index checkpoint."""
    return f"index/checkpoint_{sequence}.json.gz"


def build_file_manifest(file_record: Dict[str, Any], parts_records: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Generates the self-contained JSON manifest for a file."""
    return {
        "schema": 1,
        "file_id": file_record["id"],
        "name": file_record["name"],
        "folder_id": file_record.get("folder_id"),
        "size": file_record["size"],
        "mime_type": file_record.get("mime_type"),
        "is_encrypted": bool(file_record.get("is_encrypted", False)),
        "created_at": file_record.get("created_at"),
        "updated_at": file_record.get("updated_at"),
        "parts": [
            {
                "part_id": p["id"],
                "part_index": p["part_index"],
                "total_parts": p["total_parts"],
                "part_sha256": p["part_sha256"],
                "size": p["size"],
                "object_key": get_part_object_key(p["part_sha256"]),
                "telegram_message_id": p.get("telegram_message_id"),
            }
            for p in sorted(parts_records, key=lambda x: x["part_index"])
        ],
    }


# =====================================================================
# Scope Filtering
# =====================================================================

def file_matches_scope(file_dict: Dict[str, Any], scope_dict: Optional[Dict[str, Any]]) -> bool:
    """Evaluates whether a file is included by the target's scope rules."""
    if not scope_dict:
        return True

    scope_type = scope_dict.get("type", "whole_library")
    folder_id = file_dict.get("folder_id")

    if scope_type == "selected_folders":
        allowed = set(scope_dict.get("folder_ids") or [])
        if folder_id not in allowed:
            return False
    elif scope_type == "exclude_folders":
        excluded = set(scope_dict.get("folder_ids") or [])
        if folder_id in excluded:
            return False

    if scope_dict.get("only_favorites") and not file_dict.get("is_favorite", False):
        return False

    min_age_days = scope_dict.get("min_age_days", 0)
    if min_age_days > 0 and file_dict.get("created_at"):
        try:
            created_dt = datetime.fromisoformat(file_dict["created_at"])
            if (datetime.now(timezone.utc) - created_dt).total_days() < min_age_days:
                return False
        except Exception:
            pass

    return True


# =====================================================================
# Target Factory
# =====================================================================

def instantiate_target(
    target_model: MirrorTarget,
    user_client=None,
    passphrase: Optional[str] = None,
) -> BaseMirrorTarget:
    """Instantiates the appropriate MirrorTarget implementation from model record."""
    try:
        config = json.loads(target_model.config_json)
    except Exception:
        config = {}

    target_type = target_model.target_type.lower()
    if target_type == "local":
        return LocalFolderTarget(target_model.id, config)
    elif target_type == "s3":
        return S3CompatibleTarget(target_model.id, config)
    elif target_type == "telegram":
        return TelegramChannelTarget(target_model.id, config, user_client=user_client)
    else:
        raise ValueError(f"Unsupported mirror target type: {target_type}")


# =====================================================================
# Helper: Async Byte Stream from In-Memory Bytes
# =====================================================================

async def async_bytes_stream(data: bytes, chunk_size: int = 64 * 1024) -> AsyncIterator[bytes]:
    for i in range(0, len(data), chunk_size):
        yield data[i:i + chunk_size]


# =====================================================================
# Job Handlers
# =====================================================================

async def handle_mirror_scan(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """
    Scans files and prepares pending MirrorItem records for a target.
    Follows three-phase rule (short read -> in-memory diff -> short write).
    """
    target_id = payload.get("target_id")
    user_id = payload.get("user_id")
    if not target_id:
        raise ValueError("target_id is required for mirror.scan")

    # Phase A: Short DB read
    with database.SessionLocal() as db:
        target = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if not target:
            raise ValueError(f"Mirror target {target_id} not found")

        scope = json.loads(target.scope_json) if target.scope_json else {}

        # Fetch eligible files and their parts
        files = db.query(FileModel).filter(
            FileModel.user_id == user_id,
            FileModel.deleted_at == None,
        ).all()

        file_data_list = [
            {
                "id": f.id,
                "name": f.name,
                "folder_id": f.folder_id,
                "size": f.size,
                "mime_type": f.mime_type,
                "is_encrypted": f.is_encrypted,
                "is_favorite": getattr(f, "is_favorite", False),
                "created_at": f.created_at.isoformat() if f.created_at else None,
                "parts": [
                    {
                        "id": p.id,
                        "part_index": p.part_index,
                        "total_parts": len(f.parts),
                        "part_sha256": p.part_sha256,
                        "size": p.part_size,
                        "telegram_message_id": p.tg_message_id,
                    }
                    for p in f.parts
                ],
            }
            for f in files
        ]

        # Fetch existing MirrorItem keys for target
        existing_items = db.query(MirrorItem.file_id, MirrorItem.part_id).filter(
            MirrorItem.target_id == target_id
        ).all()
        existing_set = set(existing_items)

    # In-memory diff
    items_to_add = []
    total_eligible_items = 0
    total_eligible_bytes = 0

    for f in file_data_list:
        if not file_matches_scope(f, scope):
            continue

        for p in f["parts"]:
            total_eligible_items += 1
            total_eligible_bytes += p["size"]
            key = (f["id"], p["id"])
            if key not in existing_set:
                sha = p["part_sha256"]
                obj_key = get_part_object_key(sha) if sha else f"files/part_{p['id']}"
                items_to_add.append({
                    "target_id": target_id,
                    "file_id": f["id"],
                    "part_id": p["id"],
                    "object_key": obj_key,
                    "part_sha256": sha or "",
                    "status": "pending",
                })

    # Phase C: Short DB write
    with database.SessionLocal() as db:
        if items_to_add:
            for item in items_to_add:
                db.add(MirrorItem(**item))

        target = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if target:
            target.total_items = total_eligible_items
            target.total_bytes = total_eligible_bytes
            target.updated_at = datetime.now(timezone.utc)
        db.commit()

    logger.info(f"mirror.scan finished for target {target_id}: added {len(items_to_add)} pending items, total {total_eligible_items}")

    # Enqueue mirror.copy job automatically if there are pending items
    if items_to_add:
        await job_runner.enqueue_job(
            user_id=user_id,
            job_type="mirror.copy",
            payload={"target_id": target_id, "user_id": user_id},
            priority=PRIORITY_MAINTENANCE,
        )

    return {
        "target_id": target_id,
        "new_items": len(items_to_add),
        "total_items": total_eligible_items,
        "total_bytes": total_eligible_bytes,
    }


async def handle_mirror_copy(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """
    Copies pending MirrorItem records to the target.
    Adheres strictly to Rule 1 (Zero DB sessions during streaming I/O)
    and Rule 2 (JobRunner throttling).
    """
    target_id = payload.get("target_id")
    user_id = payload.get("user_id")
    passphrase = payload.get("passphrase")

    if not target_id:
        raise ValueError("target_id is required for mirror.copy")

    # Phase A: Short DB read of target & pending items
    with database.SessionLocal() as db:
        target = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if not target:
            logger.warning(f"Mirror target {target_id} not found. Skipping copy.")
            return {"status": "target_not_found"}

        if not target.is_enabled:
            logger.info(f"Mirror target {target_id} is disabled. Skipping copy.")
            return {"status": "target_disabled"}

        user = db.query(User).filter(User.id == user_id).first()
        user_data = {
            "id": user.id,
            "session_encrypted": user.session_encrypted,
            "storage_channel_id": user.storage_channel_id,
            "storage_channel_access_hash": user.storage_channel_access_hash,
        } if user else None

        # Fetch pending or failed items (up to batch of 100)
        pending_items = db.query(MirrorItem).filter(
            MirrorItem.target_id == target_id,
            MirrorItem.status.in_(["pending", "failed"]),
        ).limit(100).all()

        items_to_process = [
            {
                "id": it.id,
                "file_id": it.file_id,
                "part_id": it.part_id,
                "object_key": it.object_key,
                "part_sha256": it.part_sha256,
            }
            for it in pending_items
        ]

        target_info = {
            "id": target.id,
            "target_type": target.target_type,
            "config_json": target.config_json,
            "encryption_enabled": target.encryption_enabled,
            "bandwidth_limit_kbps": target.bandwidth_limit_kbps,
        }

    if not items_to_process:
        logger.info(f"No pending items for mirror target {target_id}")
        return {"mirrored_count": 0}

    # Connect client & target instance outside of any DB session
    user_client = None
    if user_data:
        try:
            user_client = await get_user_client_from_user_data(user_data)
        except Exception as e:
            logger.warning(f"Could not connect user client: {e}")

    # Build target instance
    try:
        config = json.loads(target_info["config_json"])
    except Exception:
        config = {}

    if target_info["target_type"] == "local":
        target_instance = LocalFolderTarget(target_id, config)
    elif target_info["target_type"] == "s3":
        target_instance = S3CompatibleTarget(target_id, config)
    elif target_info["target_type"] == "telegram":
        target_instance = TelegramChannelTarget(target_id, config, user_client=user_client)
    else:
        raise ValueError(f"Unsupported target type: {target_info['target_type']}")

    # Test target connection first
    test_res = await target_instance.test_connection()
    if not test_res.get("ok"):
        err_msg = test_res.get("message", "Target connection test failed")
        logger.warning(f"Target {target_id} unreachable: {err_msg}")
        with database.SessionLocal() as db:
            t = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
            if t:
                t.status = "attention"
                t.last_error = err_msg
                db.commit()
        await sse_manager.broadcast(user_id, "mirror.failed", {"target_id": target_id, "error": err_msg})
        return {"status": "unreachable", "error": err_msg}

    # Update status to syncing
    with database.SessionLocal() as db:
        t = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if t:
            t.status = "syncing"
            db.commit()

    processed_count = 0
    total_bytes_copied = 0

    for idx, item in enumerate(items_to_process):
        # Phase A: Short DB read of part info
        with database.SessionLocal() as db:
            part = db.query(FilePartModel).filter(FilePartModel.id == item["part_id"]).first()
            file_rec = db.query(FileModel).filter(FileModel.id == item["file_id"]).first()
            if not part or not file_rec:
                continue
            part_info = {
                "id": part.id,
                "file_id": part.file_id,
                "part_index": part.part_index,
                "total_parts": len(file_rec.parts),
                "size": part.part_size,
                "part_sha256": part.part_sha256,
                "telegram_message_id": part.tg_message_id,
            }
            file_info = {
                "id": file_rec.id,
                "name": file_rec.name,
                "folder_id": file_rec.folder_id,
                "size": file_rec.size,
                "mime_type": file_rec.mime_type,
                "is_encrypted": file_rec.is_encrypted,
                "parts": [
                    {
                        "id": p.id,
                        "part_index": p.part_index,
                        "total_parts": len(file_rec.parts),
                        "part_sha256": p.part_sha256,
                        "size": p.part_size,
                        "telegram_message_id": p.tg_message_id,
                    }
                    for p in file_rec.parts
                ],
            }

        # Phase B: Stream download from Telegram without holding DB session
        try:
            channel_peer = await get_channel_entity_from_user_data(user_client, user_data)
            msg = await run_with_floodwait(
                lambda: user_client.get_messages(channel_peer, ids=part_info["telegram_message_id"])
            )
            if not msg or not msg.media:
                raise IOError(f"Source Telegram message {part_info['telegram_message_id']} not found or has no media")

            # Stream generator from Telegram
            async def _tg_stream():
                async for chunk in user_client.iter_download(msg.media, chunk_size=256 * 1024):
                    yield chunk

            stream_to_upload = _tg_stream()
            stream_size = part_info["size"]

            # Optional client-side encryption for non-Telegram targets
            if target_info["encryption_enabled"] and passphrase and target_info["target_type"] != "telegram":
                stream_to_upload = encrypt_stream(stream_to_upload, passphrase)
                stream_size = part_info["size"] + 32 + (part_info["size"] // (256 * 1024) + 1) * 20

            # Upload to mirror target
            metadata = {
                "file_id": file_info["id"],
                "part_id": part_info["id"],
                "part_index": part_info["part_index"],
                "filename": file_info["name"],
                "part_sha256": part_info["part_sha256"],
                "source_msg_id": part_info["telegram_message_id"],
                "source_peer": channel_peer,
            }

            put_res = await target_instance.put(
                object_key=item["object_key"],
                stream=stream_to_upload,
                size=stream_size,
                metadata=metadata,
            )

            # Write file manifest to mirror target
            manifest_dict = build_file_manifest(file_info, file_info["parts"])
            manifest_bytes = json.dumps(manifest_dict, indent=2).encode("utf-8")
            manifest_key = get_manifest_object_key(file_info["id"])
            await target_instance.put(
                object_key=manifest_key,
                stream=async_bytes_stream(manifest_bytes),
                size=len(manifest_bytes),
                metadata={"type": "manifest", "file_id": file_info["id"]},
            )

            # Phase C: Short DB write (mark mirrored)
            with database.SessionLocal() as db:
                it = db.query(MirrorItem).filter(MirrorItem.id == item["id"]).first()
                if it:
                    it.status = "mirrored"
                    it.bytes_transferred = put_res.get("size", part_info["size"])
                    it.mirrored_at = datetime.now(timezone.utc)
                    it.last_error = None

                tgt = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
                if tgt:
                    tgt.mirrored_items = db.query(MirrorItem).filter(
                        MirrorItem.target_id == target_id,
                        MirrorItem.status == "mirrored",
                    ).count()
                    tgt.mirrored_bytes = tgt.mirrored_bytes + put_res.get("size", part_info["size"])
                    tgt.last_run_at = datetime.now(timezone.utc)
                db.commit()

            processed_count += 1
            total_bytes_copied += put_res.get("size", part_info["size"])

            # Real-time SSE progress
            await sse_manager.broadcast(
                user_id,
                "mirror.progress",
                {
                    "target_id": target_id,
                    "file_id": file_info["id"],
                    "filename": file_info["name"],
                    "part_index": part_info["part_index"],
                    "mirrored_items": processed_count,
                    "total_items": len(items_to_process),
                    "bytes_copied": total_bytes_copied,
                },
            )

            # Progress callback for JobRunner
            if progress_cb:
                await progress_cb(idx + 1, len(items_to_process))

            # Bandwidth throttling
            limit_kbps = target_info.get("bandwidth_limit_kbps", 0)
            if limit_kbps > 0:
                delay = (put_res.get("size", part_info["size"]) / (limit_kbps * 1024))
                await asyncio.sleep(min(delay, 2.0))

        except Exception as e:
            logger.error(f"Failed to mirror item {item['id']}: {e}", exc_info=True)
            with database.SessionLocal() as db:
                it = db.query(MirrorItem).filter(MirrorItem.id == item["id"]).first()
                if it:
                    it.status = "failed"
                    it.consecutive_failures += 1
                    it.last_error = str(e)
                tgt = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
                if tgt:
                    tgt.failed_items = db.query(MirrorItem).filter(
                        MirrorItem.target_id == target_id,
                        MirrorItem.status == "failed",
                    ).count()
                    tgt.last_error = str(e)
                db.commit()

            await sse_manager.broadcast(
                user_id,
                "mirror.failed",
                {
                    "target_id": target_id,
                    "item_id": item["id"],
                    "error": str(e),
                },
            )

    # Final Phase C: Update target status
    with database.SessionLocal() as db:
        tgt = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if tgt:
            tgt.status = "healthy" if tgt.failed_items == 0 else "attention"
            tgt.last_run_at = datetime.now(timezone.utc)
            db.commit()

    await sse_manager.broadcast(
        user_id,
        "mirror.completed",
        {
            "target_id": target_id,
            "mirrored_count": processed_count,
            "bytes_copied": total_bytes_copied,
        },
    )

    return {
        "target_id": target_id,
        "mirrored_count": processed_count,
        "bytes_copied": total_bytes_copied,
    }


async def handle_mirror_verify(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """
    Verifies mirrored items on the target.
    Checks remote existence and hashes.
    """
    target_id = payload.get("target_id")
    user_id = payload.get("user_id")

    with database.SessionLocal() as db:
        target = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if not target:
            raise ValueError(f"Mirror target {target_id} not found")

        items = db.query(MirrorItem).filter(
            MirrorItem.target_id == target_id,
            MirrorItem.status == "mirrored",
        ).all()

        items_to_check = [
            {
                "id": it.id,
                "object_key": it.object_key,
                "part_sha256": it.part_sha256,
            }
            for it in items
        ]
        target_info = {
            "id": target.id,
            "target_type": target.target_type,
            "config_json": target.config_json,
        }

    # Instantiate target
    config = json.loads(target_info["config_json"])
    if target_info["target_type"] == "local":
        target_instance = LocalFolderTarget(target_id, config)
    elif target_info["target_type"] == "s3":
        target_instance = S3CompatibleTarget(target_id, config)
    else:
        target_instance = TelegramChannelTarget(target_id, config)

    verified_count = 0
    failed_count = 0

    for idx, item in enumerate(items_to_check):
        exists = await target_instance.exists(item["object_key"], sha256=item["part_sha256"])
        now = datetime.now(timezone.utc)

        with database.SessionLocal() as db:
            it = db.query(MirrorItem).filter(MirrorItem.id == item["id"]).first()
            if it:
                if exists:
                    it.last_verified_at = now
                    verified_count += 1
                else:
                    it.status = "failed"
                    it.last_error = "Object missing or hash mismatch during verification"
                    failed_count += 1
            db.commit()

        if progress_cb:
            await progress_cb(idx + 1, len(items_to_check))

    with database.SessionLocal() as db:
        tgt = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if tgt:
            tgt.failed_items = db.query(MirrorItem).filter(
                MirrorItem.target_id == target_id,
                MirrorItem.status == "failed",
            ).count()
            tgt.status = "healthy" if tgt.failed_items == 0 else "attention"
            db.commit()

    await sse_manager.broadcast(
        user_id,
        "mirror.verified",
        {
            "target_id": target_id,
            "verified_count": verified_count,
            "failed_count": failed_count,
        },
    )

    return {
        "target_id": target_id,
        "verified_count": verified_count,
        "failed_count": failed_count,
    }


async def handle_mirror_prune(job_id: str, payload: Dict[str, Any], progress_cb) -> Dict[str, Any]:
    """
    Applies the target's delete policy (e.g. retention_days).
    """
    target_id = payload.get("target_id")

    with database.SessionLocal() as db:
        target = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if not target or target.delete_policy != "retention_days":
            return {"pruned_count": 0}

        cutoff = datetime.now(timezone.utc) - timedelta(days=target.retention_days)
        items_to_prune = db.query(MirrorItem).filter(
            MirrorItem.target_id == target_id,
            MirrorItem.deleted_from_source_at <= cutoff,
            MirrorItem.status != "deleted",
        ).all()

        prune_keys = [{"id": it.id, "object_key": it.object_key} for it in items_to_prune]
        config = json.loads(target.config_json)
        target_type = target.target_type

    if not prune_keys:
        return {"pruned_count": 0}

    if target_type == "local":
        target_instance = LocalFolderTarget(target_id, config)
    elif target_type == "s3":
        target_instance = S3CompatibleTarget(target_id, config)
    else:
        target_instance = TelegramChannelTarget(target_id, config)

    pruned = 0
    for it in prune_keys:
        deleted = await target_instance.delete(it["object_key"])
        if deleted:
            with database.SessionLocal() as db:
                rec = db.query(MirrorItem).filter(MirrorItem.id == it["id"]).first()
                if rec:
                    rec.status = "deleted"
                db.commit()
            pruned += 1

    return {"pruned_count": pruned}


# =====================================================================
# Single-File Repair Integration for T1-2
# =====================================================================

async def repair_file_from_mirror(file_id: str, user_id: int) -> Dict[str, Any]:
    """
    Repairs a missing or corrupted file part in Telegram by fetching it
    from the first available healthy mirror target and re-uploading to Telegram.
    """
    # Phase A: Short DB read of file & mirror items
    with database.SessionLocal() as db:
        file_rec = db.query(FileModel).filter(FileModel.id == file_id).first()
        if not file_rec:
            raise ValueError(f"File {file_id} not found")

        # Find healthy mirror items for this file
        mirror_items = db.query(MirrorItem, MirrorTarget).join(
            MirrorTarget, MirrorItem.target_id == MirrorTarget.id
        ).filter(
            MirrorItem.file_id == file_id,
            MirrorItem.status == "mirrored",
            MirrorTarget.status == "healthy",
        ).all()

        if not mirror_items:
            raise ValueError(f"No healthy mirror targets contain mirrored copies of file {file_id}")

        user = db.query(User).filter(User.id == user_id).first()
        user_data = {
            "id": user.id,
            "session_encrypted": user.session_encrypted,
            "storage_channel_id": user.storage_channel_id,
            "storage_channel_access_hash": user.storage_channel_access_hash,
        }

        file_parts = [
            {
                "id": p.id,
                "part_index": p.part_index,
                "total_parts": len(file_rec.parts),
                "part_sha256": p.part_sha256,
                "size": p.part_size,
                "telegram_message_id": p.tg_message_id,
            }
            for p in file_rec.parts
        ]
        file_name = file_rec.name

    # Group mirror items by part_id
    items_by_part = {}
    for m_item, m_target in mirror_items:
        if m_item.part_id not in items_by_part:
            items_by_part[m_item.part_id] = (m_item, m_target)

    user_client = await get_user_client_from_user_data(user_data)
    channel_peer = await get_channel_entity_from_user_data(user_client, user_data)

    repaired_parts = 0
    # For each part, stream from mirror and re-upload to Telegram
    for part in file_parts:
        if part["id"] not in items_by_part:
            continue
        m_item, m_target = items_by_part[part["id"]]
        target_config = json.loads(m_target.config_json)

        if m_target.target_type == "local":
            target_inst = LocalFolderTarget(m_target.id, target_config)
        elif m_target.target_type == "s3":
            target_inst = S3CompatibleTarget(m_target.id, target_config)
        else:
            target_inst = TelegramChannelTarget(m_target.id, target_config, user_client=user_client)

        # Stream bytes from mirror to a temp file
        temp_dir = tempfile.gettempdir()
        temp_path = os.path.join(temp_dir, f"tv_repair_{file_id}_{part['part_index']}.tmp")
        try:
            with open(temp_path, "wb") as f:
                async for chunk in target_inst.get(m_item.object_key):
                    f.write(chunk)

            # Build TV1 caption
            from app.services.caption_metadata import format_caption
            caption = format_caption(
                file_id=file_id,
                upload_group_id=file_id,
                part_index=part["part_index"],
                total_parts=part["total_parts"],
                part_sha256=part["part_sha256"],
                part_size=part["size"],
                total_size=part["size"] * part["total_parts"],
                file_name=file_name,
            )

            new_msg_id = await upload_file_as_document(
                client=user_client,
                channel_peer=channel_peer,
                file_path=temp_path,
                file_name=file_name,
                caption=caption,
            )

            # Update DB with new telegram_message_id
            with database.SessionLocal() as db:
                p_rec = db.query(FilePartModel).filter(FilePartModel.id == part["id"]).first()
                if p_rec:
                    p_rec.tg_message_id = new_msg_id
                f_rec = db.query(FileModel).filter(FileModel.id == file_id).first()
                if f_rec:
                    f_rec.is_missing = False
                    f_rec.is_lost = False
                    f_rec.last_check_result = "ok"
                db.commit()

            repaired_parts += 1
        finally:
            if os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except Exception:
                    pass

    return {
        "file_id": file_id,
        "repaired_parts": repaired_parts,
        "status": "repaired",
    }


# =====================================================================
# Full Library Disaster Recovery Restore
# =====================================================================

async def restore_library_from_mirror(
    target_id: str,
    user_id: int,
    reupload_to_telegram: bool = False,
) -> Dict[str, Any]:
    """
    Rebuilds the entire library from a mirror target's manifests and index.
    Even if the local database was completely destroyed, this reconstructs
    all Folders, Files, and FilePart records.
    """
    with database.SessionLocal() as db:
        target = db.query(MirrorTarget).filter(MirrorTarget.id == target_id).first()
        if not target:
            raise ValueError(f"Mirror target {target_id} not found")
        config = json.loads(target.config_json)
        target_type = target.target_type

    if target_type == "local":
        target_inst = LocalFolderTarget(target_id, config)
    elif target_type == "s3":
        target_inst = S3CompatibleTarget(target_id, config)
    else:
        target_inst = TelegramChannelTarget(target_id, config)

    # 1. List all manifests
    manifest_files = await target_inst.list(prefix="manifests/")
    logger.info(f"Disaster Recovery: Found {len(manifest_files)} manifests on target {target_id}")

    restored_files = 0
    restored_parts = 0
    folders_created = 0

    for m_info in manifest_files:
        obj_key = m_info["object_key"]
        if not obj_key.endswith(".json"):
            continue

        # Download manifest JSON
        buf = bytearray()
        async for chunk in target_inst.get(obj_key):
            buf.extend(chunk)

        try:
            m_data = json.loads(buf.decode("utf-8"))
        except Exception as e:
            logger.warning(f"Failed to parse manifest {obj_key}: {e}")
            continue

        file_id = m_data.get("file_id")
        file_name = m_data.get("name")
        folder_id = m_data.get("folder_id")
        file_size = m_data.get("size", 0)
        mime = m_data.get("mime_type")
        is_encrypted = m_data.get("is_encrypted", False)
        parts_list = m_data.get("parts", [])

        # Phase C: DB restore
        with database.SessionLocal() as db:
            # Ensure folder exists if folder_id is set
            if folder_id:
                folder = db.query(FolderModel).filter(FolderModel.id == folder_id).first()
                if not folder:
                    new_folder = FolderModel(
                        id=folder_id,
                        user_id=user_id,
                        name=f"Restored Folder {folder_id[:8]}",
                    )
                    db.add(new_folder)
                    folders_created += 1

            # Ensure file exists
            file_rec = db.query(FileModel).filter(FileModel.id == file_id).first()
            if not file_rec:
                first_msg_id = parts_list[0].get("telegram_message_id") or 0 if parts_list else 0
                file_rec = FileModel(
                    id=file_id,
                    user_id=user_id,
                    folder_id=folder_id,
                    name=file_name,
                    size=file_size,
                    mime_type=mime,
                    tg_message_id=first_msg_id,
                    tg_channel_id=0,
                    is_encrypted=is_encrypted,
                    deleted_at=None,
                )
                db.add(file_rec)
                restored_files += 1

            # Reconstruct parts
            for p in parts_list:
                part_id = p.get("part_id")
                part_rec = db.query(FilePartModel).filter(FilePartModel.id == part_id).first() if part_id else None
                if not part_rec:
                    part_rec = FilePartModel(
                        id=part_id,
                        file_id=file_id,
                        part_index=p.get("part_index", 1),
                        part_sha256=p.get("part_sha256", ""),
                        part_size=p.get("size", 0),
                        tg_message_id=p.get("telegram_message_id") or 0,
                    )
                    db.add(part_rec)
                    restored_parts += 1

            db.commit()

    return {
        "target_id": target_id,
        "restored_files": restored_files,
        "restored_parts": restored_parts,
        "folders_created": folders_created,
        "status": "success",
    }


# Register mirror job handlers with job_runner
def register_mirror_handlers():
    job_runner.register_handler("mirror.scan", handle_mirror_scan)
    job_runner.register_handler("mirror.copy", handle_mirror_copy)
    job_runner.register_handler("mirror.verify", handle_mirror_verify)
    job_runner.register_handler("mirror.prune", handle_mirror_prune)


# Auto-register on import
register_mirror_handlers()
