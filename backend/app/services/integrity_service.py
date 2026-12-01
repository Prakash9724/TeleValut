"""
Integrity check service for TeleVault (Feature T1-2).

Continuously verifies that stored files exist and are uncorrupted, calculates an honest
health score, and coordinates recovery/repair actions.

Rules strictly adhered to:
- Rule 1: Database sessions are NEVER held across Telegram, disk, or network I/O.
- Rule 2: Background jobs run through JobRunner at PRIORITY_MAINTENANCE with FloodWait backoff.
- Rule 3: Exact, honest numbers and real-time SSE event publishing.
- Rule 5: Secrets are never logged or leaked.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import hashlib
import logging
import random
import time
from typing import Any, Callable, Coroutine, Dict, List, Optional, Tuple

from telethon import TelegramClient
from telethon.errors import FloodWaitError

import app.database as database
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.integrity_check import IntegrityCheck
from app.models.user import User
from app.services.audit import audit
from app.services.caption_metadata import parse_caption
from app.services.job_runner import job_runner, PRIORITY_MAINTENANCE
from app.services.sse_manager import sse_manager
from app.services.telegram_client import (
    get_channel_entity_from_user_data,
    get_user_client_from_user_data,
)

logger = logging.getLogger("televault.integrity")

# Check Types
CHECK_TYPE_EXISTS = "exists"
CHECK_TYPE_DEEP = "deep"

# Result Codes
RESULT_OK = "ok"
RESULT_MISSING = "missing"
RESULT_SIZE_MISMATCH = "size_mismatch"
RESULT_HASH_MISMATCH = "hash_mismatch"
RESULT_MEDIA_MISSING = "media_missing"
RESULT_ERROR = "error"
RESULT_BASELINED = "baselined"

FAILED_RESULTS = frozenset({
    RESULT_MISSING,
    RESULT_SIZE_MISMATCH,
    RESULT_HASH_MISMATCH,
    RESULT_MEDIA_MISSING,
    RESULT_ERROR,
})


class IntegrityService:
    """
    Core integrity verification engine.
    """

    @staticmethod
    def get_user_data(user_id: int) -> Optional[Dict[str, Any]]:
        """Extracts detached user settings in a short DB session."""
        with database.SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                return None
            return {
                "id": user.id,
                "session_encrypted": user.session_encrypted,
                "storage_channel_id": user.storage_channel_id,
                "storage_channel_access_hash": user.storage_channel_access_hash,
                "integrity_enabled": user.integrity_enabled,
                "integrity_daily_budget_bytes": user.integrity_daily_budget_bytes,
                "integrity_window_start": user.integrity_window_start,
                "integrity_window_end": user.integrity_window_end,
                "integrity_max_concurrent": user.integrity_max_concurrent,
                "integrity_bytes_checked_today": user.integrity_bytes_checked_today,
                "integrity_budget_date": user.integrity_budget_date,
                "last_integrity_run_at": user.last_integrity_run_at,
            }

    @staticmethod
    def get_check_units(user_id: int, file_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Gathers target units (single-part files and individual multi-part slices)
        in a short DB session without holding it during checks.
        """
        units: List[Dict[str, Any]] = []
        with database.SessionLocal() as db:
            # 1. Single-part files
            single_q = db.query(FileModel).filter(
                FileModel.user_id == user_id,
                FileModel.deleted_at == None,
                ~FileModel.parts.any(),
            )
            if file_id:
                single_q = single_q.filter(FileModel.id == file_id)

            for f in single_q.all():
                units.append({
                    "file_id": f.id,
                    "part_id": None,
                    "part_index": 1,
                    "total_parts": 1,
                    "tg_message_id": f.tg_message_id,
                    "part_size": f.size,
                    "part_sha256": f.sha256,
                    "file_name": f.name,
                    "folder_id": f.folder_id,
                    "is_encrypted": f.is_encrypted,
                    "source": f.source,
                    "last_verified_at": f.last_verified_at,
                    "last_check_result": f.last_check_result,
                    "consecutive_failures": f.consecutive_failures or 0,
                    "is_lost": f.is_lost,
                    "is_missing": f.is_missing,
                })

            # 2. Multi-part files
            multi_q = (
                db.query(FilePartModel)
                .join(FileModel)
                .filter(FileModel.user_id == user_id, FileModel.deleted_at == None)
            )
            if file_id:
                multi_q = multi_q.filter(FileModel.id == file_id)

            for p in multi_q.all():
                units.append({
                    "file_id": p.file_id,
                    "part_id": p.id,
                    "part_index": p.part_index,
                    "total_parts": p.total_parts,
                    "tg_message_id": p.tg_message_id,
                    "part_size": p.part_size,
                    "part_sha256": p.part_sha256,
                    "file_name": p.file.name if p.file else "Unknown",
                    "folder_id": p.file.folder_id if p.file else None,
                    "is_encrypted": p.file.is_encrypted if p.file else False,
                    "source": p.file.source if p.file else "uploaded",
                    "last_verified_at": p.last_verified_at,
                    "last_check_result": p.last_check_result,
                    "consecutive_failures": p.consecutive_failures or 0,
                    "is_lost": p.file.is_lost if p.file else False,
                    "is_missing": p.file.is_missing if p.file else False,
                })

        return units

    @staticmethod
    def select_units_for_deep_check(
        units: List[Dict[str, Any]],
        max_items: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """
        Applies prioritization strategy for deep checks:
        1. Failed items due for recheck (exponential backoff: 1h -> 6h -> 24h)
        2. Never-verified items
        3. Oldest last_verified_at
        4. 5% random sampling
        """
        now = datetime.now(timezone.utc)
        failed_due: List[Dict[str, Any]] = []
        never_verified: List[Dict[str, Any]] = []
        oldest_verified: List[Dict[str, Any]] = []
        other_verified: List[Dict[str, Any]] = []

        for u in units:
            cf = u.get("consecutive_failures", 0)
            lv = u.get("last_verified_at")
            if lv is not None and lv.tzinfo is None:
                lv = lv.replace(tzinfo=timezone.utc)

            if cf > 0:
                if lv is None:
                    failed_due.append(u)
                else:
                    backoff_seconds = 3600 if cf == 1 else (21600 if cf == 2 else 86400)
                    if (now - lv).total_seconds() >= backoff_seconds:
                        failed_due.append(u)
            elif lv is None:
                never_verified.append(u)
            else:
                oldest_verified.append(u)

        # Sort oldest verified
        oldest_verified.sort(
            key=lambda x: (
                x["last_verified_at"].replace(tzinfo=timezone.utc)
                if x["last_verified_at"] and x["last_verified_at"].tzinfo is None
                else (x["last_verified_at"] or datetime.min.replace(tzinfo=timezone.utc))
            )
        )

        # 5% random sample from the rest
        sample_count = max(1, len(oldest_verified) // 20) if oldest_verified else 0
        sampled: List[Dict[str, Any]] = []
        if sample_count > 0 and len(oldest_verified) > sample_count:
            sampled = random.sample(oldest_verified, sample_count)

        combined = failed_due + never_verified + sampled + oldest_verified
        # Deduplicate while preserving priority order
        seen = set()
        deduped = []
        for item in combined:
            key = (item["file_id"], item.get("part_id"))
            if key not in seen:
                seen.add(key)
                deduped.append(item)

        if max_items:
            return deduped[:max_items]
        return deduped

    @staticmethod
    def check_and_reset_daily_budget(user_id: int) -> Tuple[int, int]:
        """
        Checks user's daily budget and resets bytes today if date changed.
        Returns: (bytes_checked_today, daily_budget_bytes)
        """
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with database.SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                return 0, 5 * 1024 * 1024 * 1024

            if user.integrity_budget_date != today_str:
                user.integrity_bytes_checked_today = 0
                user.integrity_budget_date = today_str
                db.commit()

            return user.integrity_bytes_checked_today, user.integrity_daily_budget_bytes

    @staticmethod
    def add_checked_bytes(user_id: int, byte_count: int):
        """Increments bytes checked today in a short DB session."""
        if byte_count <= 0:
            return
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with database.SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if user:
                if user.integrity_budget_date != today_str:
                    user.integrity_bytes_checked_today = 0
                    user.integrity_budget_date = today_str
                user.integrity_bytes_checked_today += byte_count
                user.last_integrity_run_at = datetime.now(timezone.utc)
                db.commit()

    @classmethod
    async def record_check_result(
        cls,
        user_id: int,
        unit: Dict[str, Any],
        check_type: str,
        result: str,
        bytes_checked: int = 0,
        duration_ms: int = 0,
        error: Optional[str] = None,
        new_baseline_hash: Optional[str] = None,
    ):
        """
        Records the check result in database and updates denormalized fields.
        Strictly executed in a short session following Rule 1.
        """
        now = datetime.now(timezone.utc)
        file_id = unit["file_id"]
        part_id = unit.get("part_id")
        was_failing = (
            unit.get("consecutive_failures", 0) > 0
            or unit.get("last_check_result") in FAILED_RESULTS
        )
        is_ok = result in (RESULT_OK, RESULT_BASELINED)

        with database.SessionLocal() as db:
            # 1. Insert IntegrityCheck log
            check_entry = IntegrityCheck(
                user_id=user_id,
                file_id=file_id,
                part_id=part_id,
                check_type=check_type,
                result=result,
                bytes_checked=bytes_checked,
                duration_ms=duration_ms,
                error=error,
                checked_at=now,
            )
            db.add(check_entry)

            # 2. Update FilePart if multi-part
            if part_id:
                part = db.query(FilePartModel).filter(FilePartModel.id == part_id).first()
                if part:
                    part.last_verified_at = now
                    part.last_check_result = result
                    if is_ok:
                        part.consecutive_failures = 0
                    else:
                        part.consecutive_failures = (part.consecutive_failures or 0) + 1
                    if new_baseline_hash:
                        part.part_sha256 = new_baseline_hash

            # 3. Update FileModel
            file_rec = db.query(FileModel).filter(FileModel.id == file_id).first()
            if file_rec:
                file_rec.last_verified_at = now
                file_rec.last_check_result = result
                if is_ok:
                    file_rec.consecutive_failures = 0
                    file_rec.is_missing = False
                else:
                    file_rec.consecutive_failures = (file_rec.consecutive_failures or 0) + 1
                    if result in (RESULT_MISSING, RESULT_MEDIA_MISSING):
                        file_rec.is_missing = True
                if new_baseline_hash and not part_id:
                    file_rec.sha256 = new_baseline_hash

            db.commit()

        # SSE & Audit notifications outside DB session
        if not is_ok:
            await audit(
                event_type="integrity.problem_detected",
                target_type="file",
                target_id=file_id,
                details={
                    "file_name": unit.get("file_name"),
                    "part_index": unit.get("part_index", 1),
                    "check_type": check_type,
                    "result": result,
                    "error": error,
                },
                user_id=user_id,
            )
            await sse_manager.broadcast(
                user_id,
                "integrity.problem",
                {
                    "file_id": file_id,
                    "file_name": unit.get("file_name"),
                    "part_index": unit.get("part_index", 1),
                    "total_parts": unit.get("total_parts", 1),
                    "check_type": check_type,
                    "result": result,
                    "error": error,
                    "checked_at": now.isoformat(),
                },
            )
        elif was_failing and is_ok:
            await audit(
                event_type="integrity.problem_resolved",
                target_type="file",
                target_id=file_id,
                details={
                    "file_name": unit.get("file_name"),
                    "part_index": unit.get("part_index", 1),
                    "resolved_by": f"{check_type}_check",
                    "result": result,
                },
                user_id=user_id,
            )
            await sse_manager.broadcast(
                user_id,
                "integrity.resolved",
                {
                    "file_id": file_id,
                    "file_name": unit.get("file_name"),
                    "part_index": unit.get("part_index", 1),
                    "resolved_by": f"{check_type}_check",
                    "result": result,
                    "checked_at": now.isoformat(),
                },
            )

    @classmethod
    async def check_existence_batch(
        cls,
        user_id: int,
        client: TelegramClient,
        channel_peer: Any,
        units_batch: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """
        Executes cheap existence check for a batch of up to 100 units.
        Calls client.get_messages(ids=...) in a single network round-trip.
        """
        if not units_batch:
            return []

        msg_ids = [u["tg_message_id"] for u in units_batch]
        t0 = time.perf_counter()

        try:
            messages = await client.get_messages(channel_peer, ids=msg_ids)
        except FloodWaitError as e:
            raise e
        except Exception as e:
            logger.error(f"Failed to fetch telegram messages for existence check: {e}")
            messages = [None] * len(units_batch)

        # Normalize single message response to list if 1 item requested
        if not isinstance(messages, list):
            messages = [messages]

        duration_ms = int((time.perf_counter() - t0) * 1000)
        results = []

        for idx, unit in enumerate(units_batch):
            msg = messages[idx] if idx < len(messages) else None
            result = RESULT_OK
            error: Optional[str] = None

            if msg is None or getattr(msg, "empty", False):
                result = RESULT_MISSING
                error = f"Telegram message {unit['tg_message_id']} was deleted or not found"
            elif not getattr(msg, "media", None):
                result = RESULT_MEDIA_MISSING
                error = f"Telegram message {unit['tg_message_id']} has no media attached"
            else:
                # Check media size
                media_size = None
                file_obj = getattr(msg, "file", None)
                if file_obj and hasattr(file_obj, "size"):
                    media_size = file_obj.size
                elif hasattr(msg.media, "document") and hasattr(msg.media.document, "size"):
                    media_size = msg.media.document.size

                expected_size = unit.get("part_size", 0)
                if media_size is not None and expected_size > 0 and media_size != expected_size:
                    result = RESULT_SIZE_MISMATCH
                    error = f"Size mismatch: expected {expected_size} bytes, got {media_size} bytes"
                elif msg.message and ("TV1 " in msg.message or "TV1E " in msg.message):
                    # Validate caption syntax parses correctly
                    try:
                        parsed = parse_caption(msg.message)
                        if parsed is None and "TV1 " in msg.message:
                            result = RESULT_ERROR
                            error = "Malformed TV1 caption syntax"
                    except Exception as exc:
                        if "TV1E" in msg.message and "Passphrase required" in str(exc):
                            pass  # Valid encrypted caption without session passphrase
                        else:
                            result = RESULT_ERROR
                            error = f"Caption parse error: {exc}"

            await cls.record_check_result(
                user_id=user_id,
                unit=unit,
                check_type=CHECK_TYPE_EXISTS,
                result=result,
                bytes_checked=0,
                duration_ms=duration_ms,
                error=error,
            )

            results.append({
                "file_id": unit["file_id"],
                "part_id": unit.get("part_id"),
                "result": result,
                "error": error,
            })

        return results

    @classmethod
    async def check_deep_unit(
        cls,
        user_id: int,
        client: TelegramClient,
        channel_peer: Any,
        unit: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        Executes deep SHA-256 check by streaming download.
        Follows polite budget limits and baselines imported files on first check.
        """
        part_size = unit.get("part_size", 0)
        bytes_today, budget_limit = cls.check_and_reset_daily_budget(user_id)

        # Budget enforcement
        if bytes_today + part_size > budget_limit:
            logger.info(
                f"Integrity daily budget reached for user {user_id}: "
                f"{bytes_today}/{budget_limit} bytes used today."
            )
            return {
                "status": "budget_exceeded",
                "bytes_checked_today": bytes_today,
                "budget_limit": budget_limit,
            }

        msg_id = unit["tg_message_id"]
        t0 = time.perf_counter()

        try:
            msg = await client.get_messages(channel_peer, ids=msg_id)
        except FloodWaitError as e:
            raise e
        except Exception as e:
            logger.error(f"Error fetching message {msg_id} for deep check: {e}")
            msg = None

        if msg is None or getattr(msg, "empty", False):
            duration_ms = int((time.perf_counter() - t0) * 1000)
            await cls.record_check_result(
                user_id=user_id,
                unit=unit,
                check_type=CHECK_TYPE_DEEP,
                result=RESULT_MISSING,
                bytes_checked=0,
                duration_ms=duration_ms,
                error=f"Message {msg_id} was deleted or not found in Telegram",
            )
            return {"status": "checked", "result": RESULT_MISSING}

        if not getattr(msg, "media", None):
            duration_ms = int((time.perf_counter() - t0) * 1000)
            await cls.record_check_result(
                user_id=user_id,
                unit=unit,
                check_type=CHECK_TYPE_DEEP,
                result=RESULT_MEDIA_MISSING,
                bytes_checked=0,
                duration_ms=duration_ms,
                error=f"Message {msg_id} has no media attached",
            )
            return {"status": "checked", "result": RESULT_MEDIA_MISSING}

        # Stream download and incrementally calculate SHA-256
        hasher = hashlib.sha256()
        downloaded_bytes = 0
        error: Optional[str] = None
        new_baseline_hash: Optional[str] = None

        try:
            async for chunk in client.iter_download(msg.media, chunk_size=1024 * 1024):
                hasher.update(chunk)
                downloaded_bytes += len(chunk)

            duration_ms = int((time.perf_counter() - t0) * 1000)
            computed_sha = hasher.hexdigest().lower()
            stored_sha = (unit.get("part_sha256") or "").strip().lower()
            expected_size = unit.get("part_size", 0)

            # Check media size first
            media_size = None
            file_obj = getattr(msg, "file", None)
            if file_obj and hasattr(file_obj, "size"):
                media_size = file_obj.size
            elif hasattr(msg.media, "document") and hasattr(msg.media.document, "size"):
                media_size = msg.media.document.size

            if (media_size is not None and expected_size > 0 and media_size != expected_size) or (expected_size > 0 and downloaded_bytes > 0 and downloaded_bytes != expected_size):
                result = RESULT_SIZE_MISMATCH
                error = f"Size mismatch: expected {expected_size} bytes, got {media_size or downloaded_bytes} bytes"
            elif not stored_sha:
                # First deep check on imported file -> baseline it!
                result = RESULT_BASELINED
                new_baseline_hash = computed_sha
                logger.info(f"File {unit['file_id']} baselined with SHA-256: {computed_sha}")
            elif computed_sha == stored_sha:
                result = RESULT_OK
            else:
                result = RESULT_HASH_MISMATCH
                error = f"Hash mismatch: expected {stored_sha}, calculated {computed_sha}"

        except FloodWaitError as e:
            raise e
        except Exception as exc:
            duration_ms = int((time.perf_counter() - t0) * 1000)
            result = RESULT_ERROR
            error = f"Streaming download error: {exc}"

        # Update budget and record result
        cls.add_checked_bytes(user_id, downloaded_bytes)
        await cls.record_check_result(
            user_id=user_id,
            unit=unit,
            check_type=CHECK_TYPE_DEEP,
            result=result,
            bytes_checked=downloaded_bytes,
            duration_ms=duration_ms,
            error=error,
            new_baseline_hash=new_baseline_hash,
        )

        return {
            "status": "checked",
            "result": result,
            "bytes_checked": downloaded_bytes,
            "error": error,
        }

    @staticmethod
    def get_health_score(user_id: int) -> Dict[str, Any]:
        """
        Computes accurate, unpadded health score and coverage metrics.
        Formula:
          Coverage = (parts with successful deep check in last 90 days / total active parts) * 100%
          Existence = (parts with latest existence check == 'ok' / total checked parts) * 100%
          Integrity = (deep-checked parts with 'ok' or 'baselined' / total deep-checked parts) * 100%
          Status: Healthy (0 problems & coverage >= 90%), Checking (0 problems & coverage < 90%), Attention (>0 problems)
        """
        now = datetime.now(timezone.utc)
        ninety_days_ago = now - timedelta(days=90)

        with database.SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            bytes_today = user.integrity_bytes_checked_today if user else 0
            daily_budget = user.integrity_daily_budget_bytes if user else (5 * 1024 * 1024 * 1024)
            last_run = user.last_integrity_run_at if user else None

            # Total non-deleted files
            total_files = (
                db.query(FileModel)
                .filter(FileModel.user_id == user_id, FileModel.deleted_at == None)
                .count()
            )

            # Active parts (single-part files count as 1 part + multi-part rows)
            single_q = db.query(FileModel).filter(
                FileModel.user_id == user_id,
                FileModel.deleted_at == None,
                ~FileModel.parts.any(),
            )
            total_single_parts = single_q.count()

            multi_q = (
                db.query(FilePartModel)
                .join(FileModel)
                .filter(FileModel.user_id == user_id, FileModel.deleted_at == None)
            )
            total_multi_parts = multi_q.count()
            total_active_parts = total_single_parts + total_multi_parts

            if total_active_parts == 0:
                return {
                    "status": "Healthy",
                    "coverage_percent": 100.0,
                    "existence_percent": 100.0,
                    "integrity_percent": 100.0,
                    "total_files": 0,
                    "verified_files_90d": 0,
                    "total_parts": 0,
                    "verified_parts_90d": 0,
                    "problems_count": 0,
                    "bytes_checked_today": bytes_today,
                    "daily_budget_bytes": daily_budget,
                    "last_run_at": last_run.isoformat() if last_run else None,
                    "summary": "0 of 0 files verified in the last 90 days. 0 problems.",
                }

            # Parts verified in last 90 days
            single_verified_90d = single_q.filter(
                FileModel.last_verified_at >= ninety_days_ago,
                FileModel.last_check_result.in_([RESULT_OK, RESULT_BASELINED]),
            ).count()

            multi_verified_90d = multi_q.filter(
                FilePartModel.last_verified_at >= ninety_days_ago,
                FilePartModel.last_check_result.in_([RESULT_OK, RESULT_BASELINED]),
            ).count()

            verified_parts_90d = single_verified_90d + multi_verified_90d
            coverage_percent = round((verified_parts_90d / total_active_parts) * 100.0, 1)

            # Files verified in last 90 days
            files_verified_90d = (
                db.query(FileModel)
                .filter(
                    FileModel.user_id == user_id,
                    FileModel.deleted_at == None,
                    FileModel.last_verified_at >= ninety_days_ago,
                    FileModel.last_check_result.in_([RESULT_OK, RESULT_BASELINED]),
                )
                .count()
            )

            # Existence check rate
            checked_single = single_q.filter(FileModel.last_check_result != None).count()
            checked_multi = multi_q.filter(FilePartModel.last_check_result != None).count()
            total_checked = checked_single + checked_multi

            ok_single = single_q.filter(
                FileModel.last_check_result.in_([RESULT_OK, RESULT_BASELINED])
            ).count()
            ok_multi = multi_q.filter(
                FilePartModel.last_check_result.in_([RESULT_OK, RESULT_BASELINED])
            ).count()
            total_ok = ok_single + ok_multi
            existence_percent = (
                round((total_ok / total_checked) * 100.0, 1) if total_checked > 0 else 100.0
            )

            # Deep check integrity rate
            deep_ok_count = (
                db.query(IntegrityCheck)
                .filter(
                    IntegrityCheck.user_id == user_id,
                    IntegrityCheck.check_type == CHECK_TYPE_DEEP,
                    IntegrityCheck.result.in_([RESULT_OK, RESULT_BASELINED]),
                )
                .count()
            )
            deep_total_count = (
                db.query(IntegrityCheck)
                .filter(
                    IntegrityCheck.user_id == user_id,
                    IntegrityCheck.check_type == CHECK_TYPE_DEEP,
                )
                .count()
            )
            integrity_percent = (
                round((deep_ok_count / deep_total_count) * 100.0, 1)
                if deep_total_count > 0
                else 100.0
            )

            # Problem files count
            problem_files_count = (
                db.query(FileModel)
                .filter(
                    FileModel.user_id == user_id,
                    FileModel.deleted_at == None,
                    (
                        (FileModel.is_lost == True)
                        | (FileModel.is_missing == True)
                        | (FileModel.consecutive_failures > 0)
                        | (FileModel.last_check_result.in_(list(FAILED_RESULTS)))
                        | (
                            FileModel.parts.any(
                                (FilePartModel.consecutive_failures > 0)
                                | (FilePartModel.last_check_result.in_(list(FAILED_RESULTS)))
                            )
                        )
                    ),
                )
                .distinct()
                .count()
            )

            if problem_files_count > 0:
                status = "Attention"
            elif coverage_percent >= 90.0:
                status = "Healthy"
            else:
                status = "Checking"

            summary = (
                f"{files_verified_90d} of {total_files} files verified in the last 90 days. "
                f"{problem_files_count} problems."
            )

            return {
                "status": status,
                "coverage_percent": coverage_percent,
                "existence_percent": existence_percent,
                "integrity_percent": integrity_percent,
                "total_files": total_files,
                "verified_files_90d": files_verified_90d,
                "total_parts": total_active_parts,
                "verified_parts_90d": verified_parts_90d,
                "problems_count": problem_files_count,
                "bytes_checked_today": bytes_today,
                "daily_budget_bytes": daily_budget,
                "last_run_at": last_run.isoformat() if last_run else None,
                "summary": summary,
            }

    @staticmethod
    def get_problems(user_id: int) -> List[Dict[str, Any]]:
        """
        Lists all active problems across user's files and parts.
        """
        problems: List[Dict[str, Any]] = []
        with database.SessionLocal() as db:
            query = (
                db.query(FileModel)
                .filter(
                    FileModel.user_id == user_id,
                    FileModel.deleted_at == None,
                    (
                        (FileModel.is_lost == True)
                        | (FileModel.is_missing == True)
                        | (FileModel.consecutive_failures > 0)
                        | (FileModel.last_check_result.in_(list(FAILED_RESULTS)))
                        | (
                            FileModel.parts.any(
                                (FilePartModel.consecutive_failures > 0)
                                | (FilePartModel.last_check_result.in_(list(FAILED_RESULTS)))
                            )
                        )
                    ),
                )
                .order_by(FileModel.last_verified_at.desc())
            )

            for f in query.all():
                # Check multi-part issues
                f_parts = f.parts
                if f_parts:
                    for p in f_parts:
                        if p.consecutive_failures > 0 or p.last_check_result in FAILED_RESULTS:
                            problems.append({
                                "file_id": f.id,
                                "file_name": f.name,
                                "part_id": p.id,
                                "part_index": p.part_index,
                                "total_parts": p.total_parts,
                                "folder_id": f.folder_id,
                                "size": p.part_size,
                                "error_type": p.last_check_result or "error",
                                "last_checked_at": (
                                    p.last_verified_at.isoformat() if p.last_verified_at else None
                                ),
                                "consecutive_failures": p.consecutive_failures,
                                "is_lost": f.is_lost,
                                "is_missing": f.is_missing,
                            })
                else:
                    # Single-part file issue
                    err_type = (
                        "lost"
                        if f.is_lost
                        else ("missing" if f.is_missing else (f.last_check_result or "error"))
                    )
                    problems.append({
                        "file_id": f.id,
                        "file_name": f.name,
                        "part_id": None,
                        "part_index": 1,
                        "total_parts": 1,
                        "folder_id": f.folder_id,
                        "size": f.size,
                        "error_type": err_type,
                        "last_checked_at": (
                            f.last_verified_at.isoformat() if f.last_verified_at else None
                        ),
                        "consecutive_failures": f.consecutive_failures,
                        "is_lost": f.is_lost,
                        "is_missing": f.is_missing,
                    })

        return problems

    @staticmethod
    def get_history(user_id: int, limit: int = 20) -> List[Dict[str, Any]]:
        """Returns the most recent integrity check logs."""
        history = []
        with database.SessionLocal() as db:
            records = (
                db.query(IntegrityCheck)
                .filter(IntegrityCheck.user_id == user_id)
                .order_by(IntegrityCheck.checked_at.desc())
                .limit(limit)
                .all()
            )
            for r in records:
                history.append({
                    "id": r.id,
                    "file_id": r.file_id,
                    "file_name": r.file.name if r.file else "Unknown",
                    "part_id": r.part_id,
                    "check_type": r.check_type,
                    "result": r.result,
                    "bytes_checked": r.bytes_checked,
                    "duration_ms": r.duration_ms,
                    "error": r.error,
                    "checked_at": r.checked_at.isoformat() if r.checked_at else None,
                })
        return history

    @staticmethod
    def compact_history(days: int = 180) -> int:
        """Prunes historical check records older than specified retention days."""
        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        with database.SessionLocal() as db:
            deleted = (
                db.query(IntegrityCheck)
                .filter(IntegrityCheck.checked_at < cutoff)
                .delete(synchronize_session=False)
            )
            db.commit()
            return deleted


integrity_service = IntegrityService()


# ==============================================================================
# JobRunner Handlers for Integrity Checks
# ==============================================================================

async def handle_integrity_cycle(
    job_id: str,
    payload: Dict[str, Any],
    progress_cb: Callable[[int, int], Coroutine[Any, Any, None]],
) -> Dict[str, Any]:
    """
    Background worker handler for scheduled or manual integrity cycles.
    """
    user_id = payload.get("user_id")
    check_type = payload.get("check_type", "all")  # "exists", "deep", or "all"
    force = payload.get("force", False)

    if not user_id:
        return {"status": "error", "message": "Missing user_id"}

    user_data = integrity_service.get_user_data(user_id)
    if not user_data:
        return {"status": "error", "message": "User not found"}

    if not force and not user_data.get("integrity_enabled", True):
        logger.info(f"Integrity check skipped: disabled for user {user_id}")
        return {"status": "skipped", "reason": "disabled"}

    # Time window check (skip if force=True)
    if not force:
        w_start = user_data.get("integrity_window_start", "01:00")
        w_end = user_data.get("integrity_window_end", "06:00")
        if w_start and w_end and w_start != "idle":
            now_time = datetime.now().strftime("%H:%M")
            if not (w_start <= now_time <= w_end):
                logger.info(
                    f"Integrity check deferred: current time {now_time} outside window {w_start}-{w_end}"
                )
                return {"status": "deferred", "reason": "outside_window"}

    client = await get_user_client_from_user_data(user_data)
    channel_peer = await get_channel_entity_from_user_data(client, user_data)

    units = integrity_service.get_check_units(user_id)
    total_units = len(units)
    if total_units == 0:
        await progress_cb(0, 0)
        return {"status": "completed", "checked": 0}

    checked_count = 0

    # Phase 1: Existence Check (cheap, batched in 100s)
    if check_type in ("exists", "all"):
        batch_size = 100
        for i in range(0, total_units, batch_size):
            # Check user activity; pause/yield politely if user is active
            while job_runner.is_user_active():
                await asyncio.sleep(2.0)

            batch = units[i : i + batch_size]
            await integrity_service.check_existence_batch(
                user_id=user_id,
                client=client,
                channel_peer=channel_peer,
                units_batch=batch,
            )
            checked_count += len(batch)
            await progress_cb(checked_count, total_units)

            # Broadcast SSE progress
            health = integrity_service.get_health_score(user_id)
            await sse_manager.broadcast(
                user_id,
                "integrity.progress",
                {
                    "job_id": job_id,
                    "phase": "existence",
                    "progress": checked_count,
                    "total": total_units,
                    "coverage_percent": health["coverage_percent"],
                    "problems_count": health["problems_count"],
                    "bytes_checked_today": health["bytes_checked_today"],
                    "daily_budget_bytes": health["daily_budget_bytes"],
                },
            )

    # Phase 2: Deep Check (streaming download, priority selection, daily budget respected)
    if check_type in ("deep", "all"):
        deep_units = integrity_service.select_units_for_deep_check(units)
        deep_total = len(deep_units)
        deep_done = 0

        for unit in deep_units:
            while job_runner.is_user_active():
                await asyncio.sleep(2.0)

            res = await integrity_service.check_deep_unit(
                user_id=user_id,
                client=client,
                channel_peer=channel_peer,
                unit=unit,
            )
            if res.get("status") == "budget_exceeded":
                logger.info(f"Integrity deep check stopped: daily budget exhausted for user {user_id}")
                break

            deep_done += 1
            await progress_cb(deep_done, deep_total)

            health = integrity_service.get_health_score(user_id)
            await sse_manager.broadcast(
                user_id,
                "integrity.progress",
                {
                    "job_id": job_id,
                    "phase": "deep",
                    "progress": deep_done,
                    "total": deep_total,
                    "coverage_percent": health["coverage_percent"],
                    "problems_count": health["problems_count"],
                    "bytes_checked_today": health["bytes_checked_today"],
                    "daily_budget_bytes": health["daily_budget_bytes"],
                },
            )

    # 180-day history compaction run at cycle end
    integrity_service.compact_history(days=180)

    final_health = integrity_service.get_health_score(user_id)
    return {
        "status": "completed",
        "health": final_health,
    }


async def handle_integrity_recheck(
    job_id: str,
    payload: Dict[str, Any],
    progress_cb: Callable[[int, int], Coroutine[Any, Any, None]],
) -> Dict[str, Any]:
    """
    Handler for immediately rechecking a specific file or part.
    """
    user_id = payload.get("user_id")
    file_id = payload.get("file_id")

    if not user_id or not file_id:
        return {"status": "error", "message": "Missing user_id or file_id"}

    user_data = integrity_service.get_user_data(user_id)
    if not user_data:
        return {"status": "error", "message": "User not found"}

    client = await get_user_client_from_user_data(user_data)
    channel_peer = await get_channel_entity_from_user_data(client, user_data)

    units = integrity_service.get_check_units(user_id, file_id=file_id)
    if not units:
        return {"status": "error", "message": "File not found"}

    await progress_cb(0, len(units))

    # 1. First run existence check
    await integrity_service.check_existence_batch(
        user_id=user_id,
        client=client,
        channel_peer=channel_peer,
        units_batch=units,
    )

    # 2. Then run deep check on each part of the file
    for idx, unit in enumerate(units):
        await integrity_service.check_deep_unit(
            user_id=user_id,
            client=client,
            channel_peer=channel_peer,
            unit=unit,
        )
        await progress_cb(idx + 1, len(units))

    final_health = integrity_service.get_health_score(user_id)
    return {"status": "completed", "file_id": file_id, "health": final_health}


# Register handlers with JobRunner
job_runner.register_handler("integrity.cycle", handle_integrity_cycle)
job_runner.register_handler("integrity.recheck_item", handle_integrity_recheck)
