import asyncio
from datetime import datetime, timezone
import logging
import os
import re
from typing import Any, Dict, List, Optional, Tuple
import uuid

from fastapi import HTTPException
from sqlalchemy import func
from sqlalchemy.orm import Session
from telethon import TelegramClient
from telethon.errors import FloodWaitError
from telethon.tl.types import (
    Channel,
    Chat,
    DocumentAttributeAudio,
    DocumentAttributeFilename,
    DocumentAttributeImageSize,
    DocumentAttributeVideo,
    InputMessagesFilterDocument,
    InputMessagesFilterMusic,
    InputMessagesFilterPhotos,
    InputMessagesFilterVideo,
    InputMessagesFilterVoice,
    InputPeerChannel,
    InputPeerSelf,
    PeerChannel,
    Photo,
    User as TgUser,
)

from app.database import SessionLocal
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel
from app.models.import_job import ImportJob
from app.models.import_source import ImportSource
from app.models.sync import SyncRun
from app.models.user import User
from app.schemas.import_source import CategoryCount, ScanPreviewResponse
from app.services.telegram_client import (
    get_channel_entity,
    get_user_client,
    resolve_channel_peer,
    run_with_floodwait,
)
from app.services.thumbnail_worker import (
    enqueue_thumbnail,
    enqueue_thumbnails_batch,
    schedule_thumbnail_generation,
)
from app.services.sse_manager import sse_manager
from app.services.sync_service import batch_insert_sync_items
from app.services.classifier import classify

logger = logging.getLogger("televault.import_manager")

# In-memory storage for scan previews and import jobs
_scan_jobs: Dict[str, Dict[str, Any]] = {}
_import_jobs: Dict[str, Dict[str, Any]] = {}


def _sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\n\r\t]+', " ", name).strip()
    return cleaned[:120] if cleaned else "Untitled"


def _detect_split_archive(filename: str) -> bool:
    patterns = [
        r'\.part\d+\.rar$',
        r'\.\d{3}$',
        r'\.z\d{2}$',
        r'\.r\d{2}$',
        r'\.7z\.\d{3}$'
    ]
    for p in patterns:
        if re.search(p, filename, re.IGNORECASE):
            return True
    return False


def _categorize_message(msg: Any) -> Tuple[Optional[str], Optional[str], int, Optional[int], Optional[int], Optional[float], Optional[int]]:
    """
    Returns: (category, mime_type, size, width, height, duration_seconds, doc_id)
    Categories: photos, videos, audio, documents, voice_notes, other
    """
    if msg.photo:
        sizes = getattr(msg.photo, "sizes", [])
        largest = sizes[-1] if sizes else None
        w = getattr(largest, "w", None)
        h = getattr(largest, "h", None)
        # Approximate size for photo if size attr is missing
        s = getattr(largest, "size", 0)
        if not s and w and h:
            s = int(w * h * 0.25)
        return "photos", "image/jpeg", s or 100000, w, h, None, None

    if msg.document:
        doc = msg.document
        doc_id = doc.id
        size = doc.size or 0
        mime = doc.mime_type or "application/octet-stream"
        w, h, duration = None, None, None
        is_voice = False
        is_video_note = False

        for attr in getattr(doc, "attributes", []):
            if isinstance(attr, DocumentAttributeVideo):
                w = attr.w
                h = attr.h
                duration = float(attr.duration)
                if getattr(attr, "round_message", False):
                    is_video_note = True
            elif isinstance(attr, DocumentAttributeAudio):
                duration = float(attr.duration)
                if getattr(attr, "voice", False):
                    is_voice = True
            elif isinstance(attr, DocumentAttributeImageSize):
                w = attr.w
                h = attr.h

        if is_voice or is_video_note:
            return "voice_notes", mime, size, w, h, duration, doc_id
        if mime.startswith("video/") or w and h and duration:
            return "videos", mime, size, w, h, duration, doc_id
        if mime.startswith("audio/"):
            return "audio", mime, size, w, h, duration, doc_id
        if mime.startswith("image/"):
            return "photos", mime, size, w, h, duration, doc_id
        return "documents", mime, size, w, h, duration, doc_id

    return None, None, 0, None, None, None, None


def _get_filename_for_message(msg: Any, category: str, mime: str, use_caption_as_name: bool = False) -> str:
    caption = (msg.text or "").strip()
    if use_caption_as_name and caption:
        first_line = caption.split("\n")[0].strip()
        first_line = _sanitize_filename(first_line)
        if first_line:
            # Check extension
            ext = ""
            if category == "photos":
                ext = ".jpg"
            elif category == "voice_notes":
                ext = ".ogg"
            elif category == "videos":
                ext = ".mp4"
            elif category == "audio":
                ext = ".mp3"
            
            if ext and not first_line.lower().endswith(ext):
                first_line += ext
            return first_line

    date_str = msg.date.strftime("%Y-%m-%d %H-%M-%S") if msg.date else "Unknown"

    if category == "photos":
        return f"Photo {date_str}.jpg"
    if category == "voice_notes":
        return f"Voice Note {date_str}.ogg"

    # Try DocumentAttributeFilename
    if msg.document:
        for attr in getattr(msg.document, "attributes", []):
            if isinstance(attr, DocumentAttributeFilename) and attr.file_name:
                return _sanitize_filename(attr.file_name)

    if category == "videos":
        return f"Video {date_str}.mp4"
    if category == "audio":
        return f"Audio {date_str}.mp3"

    return f"File {date_str}"


async def list_user_channels(client: TelegramClient, user: User, db: Session) -> List[Dict[str, Any]]:
    """Lists dialogs that are channels/supergroups and Saved Messages."""
    connected_sources = db.query(ImportSource).filter(ImportSource.user_id == user.id).all()
    connected_map = {s.tg_channel_id: s.id for s in connected_sources}

    me = await client.get_me()
    channels = []

    # 1. Saved Messages
    saved_id = me.id
    channels.append({
        "id": saved_id,
        "title": "Saved Messages",
        "username": getattr(me, "username", None),
        "participants_count": 1,
        "is_creator": True,
        "is_admin": True,
        "is_connected": saved_id in connected_map,
        "connected_source_id": connected_map.get(saved_id),
        "type": "saved_messages",
    })

    # 2. Iterate Dialogs
    async for dialog in client.iter_dialogs(limit=100):
        entity = dialog.entity
        if dialog.is_channel or dialog.is_group:
            cid = entity.id
            is_creator = getattr(entity, "creator", False) or False
            is_admin = getattr(entity, "admin_rights", None) is not None
            # Exclude televault storage channel if we want or keep it
            channels.append({
                "id": cid,
                "title": dialog.name or f"Channel {cid}",
                "username": getattr(entity, "username", None),
                "participants_count": getattr(entity, "participants_count", None),
                "is_creator": is_creator,
                "is_admin": is_admin or is_creator,
                "is_connected": cid in connected_map,
                "connected_source_id": connected_map.get(cid),
                "type": "supergroup" if getattr(entity, "megagroup", False) else "channel",
            })

    return channels


async def connect_source(user: User, channel_id: int, db: Session) -> ImportSource:
    """Connects a Telegram channel/chat as an import source."""
    existing = db.query(ImportSource).filter(
        ImportSource.user_id == user.id,
        ImportSource.tg_channel_id == channel_id
    ).first()
    if existing:
        return existing

    client = await get_user_client(user)
    me = await client.get_me()

    if channel_id == me.id:
        title = "Saved Messages"
        username = getattr(me, "username", None)
        access_hash = getattr(me, "access_hash", None)
    else:
        peer = await resolve_channel_peer(client, channel_id)
        entity = await client.get_entity(peer)
        title = getattr(entity, "title", None) or getattr(entity, "first_name", None) or f"Channel {channel_id}"
        username = getattr(entity, "username", None)
        access_hash = getattr(entity, "access_hash", None)

    source = ImportSource(
        user_id=user.id,
        tg_channel_id=channel_id,
        access_hash=access_hash,
        title=title,
        username=username,
        status="idle",
        auto_sync="off",
        destination="by_year_month"
    )
    db.add(source)
    db.commit()
    db.refresh(source)
    return source


async def run_scan_channel(user: User, source: ImportSource, db: Optional[Session] = None, job_id: Optional[str] = None) -> ScanPreviewResponse:
    """Scans the channel history without writing to DB and without holding an open DB session."""
    client = await get_user_client(user)
    channel_peer = await get_channel_entity(client, user, source.tg_channel_id, source.access_hash)

    # Pre-load already indexed tg_message_ids in a short isolated session
    with SessionLocal() as db_session:
        existing_msg_ids = set(
            r[0] for r in db_session.query(FileModel.tg_message_id).filter(
                FileModel.user_id == user.id,
                FileModel.tg_channel_id == source.tg_channel_id,
                FileModel.deleted_at == None
            ).all()
        )

    categories: Dict[str, Dict[str, int]] = {
        "photos": {"count": 0, "bytes": 0},
        "videos": {"count": 0, "bytes": 0},
        "audio": {"count": 0, "bytes": 0},
        "documents": {"count": 0, "bytes": 0},
        "voice_notes": {"count": 0, "bytes": 0},
        "other": {"count": 0, "bytes": 0},
    }

    total_messages = 0
    total_media = 0
    total_bytes = 0
    non_media_count = 0
    already_indexed_count = 0
    oldest_date: Optional[datetime] = None
    newest_date: Optional[datetime] = None

    if job_id:
        _scan_jobs[job_id] = {
            "status": "scanning",
            "source_id": source.id,
            "processed": 0,
            "total_media": 0,
            "total_bytes": 0
        }

    try:
        async for msg in client.iter_messages(channel_peer, limit=5000):
            total_messages += 1
            if job_id and total_messages % 50 == 0:
                _scan_jobs[job_id]["processed"] = total_messages
                _scan_jobs[job_id]["total_media"] = total_media
                _scan_jobs[job_id]["total_bytes"] = total_bytes
                await asyncio.sleep(0.01)

            if msg.date:
                m_date = msg.date.replace(tzinfo=timezone.utc) if msg.date.tzinfo is None else msg.date
                if newest_date is None or m_date > newest_date:
                    newest_date = m_date
                if oldest_date is None or m_date < oldest_date:
                    oldest_date = m_date

            if msg.id in existing_msg_ids:
                already_indexed_count += 1

            cat, mime, size, w, h, dur, doc_id = _categorize_message(msg)
            if not cat:
                non_media_count += 1
                continue

            total_media += 1
            total_bytes += size
            categories[cat]["count"] += 1
            categories[cat]["bytes"] += size

    except FloodWaitError as e:
        logger.warning(f"Flood wait {e.seconds}s encountered while scanning channel {source.tg_channel_id}")
        await asyncio.sleep(min(e.seconds, 5))
    except Exception as e:
        logger.error(f"Error scanning channel {source.tg_channel_id}: {e}")

    result = ScanPreviewResponse(
        source_id=source.id,
        total_messages=total_messages,
        total_media=total_media,
        total_bytes=total_bytes,
        categories={k: CategoryCount(count=v["count"], bytes=v["bytes"]) for k, v in categories.items()},
        oldest_date=oldest_date,
        newest_date=newest_date,
        non_media_count=non_media_count,
        already_indexed_count=already_indexed_count,
        job_id=job_id
    )

    if job_id:
        _scan_jobs[job_id] = {
            "status": "completed",
            "result": result.model_dump(mode="json")
        }

    return result


def _resolve_folder_path(
    db: Optional[Session] = None,
    user_id: int = 0,
    base_folder_name: str = "",
    destination: str = "root",
    msg_date: Optional[datetime] = None,
    root_folder_id: Optional[str] = None,
    cache: Optional[Dict[str, str]] = None
) -> Optional[str]:
    """Resolves or creates the destination folder hierarchy according to settings."""
    if cache is None:
        cache = {}
    if destination == "root":
        return root_folder_id

    year_str = msg_date.strftime("%Y") if msg_date else "Unknown"
    month_str = msg_date.strftime("%m") if msg_date else "01"

    def _get_or_create(name: str, parent_id: Optional[str]) -> str:
        if db is not None:
            folder = db.query(FolderModel).filter(
                FolderModel.user_id == user_id,
                FolderModel.parent_id == parent_id,
                FolderModel.name == name,
                FolderModel.deleted_at == None
            ).first()
            if not folder:
                folder = FolderModel(user_id=user_id, parent_id=parent_id, name=name)
                db.add(folder)
                db.commit()
                db.refresh(folder)
            return folder.id
        else:
            with SessionLocal() as session:
                folder = session.query(FolderModel).filter(
                    FolderModel.user_id == user_id,
                    FolderModel.parent_id == parent_id,
                    FolderModel.name == name,
                    FolderModel.deleted_at == None
                ).first()
                if not folder:
                    folder = FolderModel(user_id=user_id, parent_id=parent_id, name=name)
                    session.add(folder)
                    session.commit()
                    session.refresh(folder)
                return folder.id

    if destination == "single_folder":
        key = f"base:{base_folder_name}"
        if key in cache:
            return cache[key]
        f_id = _get_or_create(base_folder_name, root_folder_id)
        cache[key] = f_id
        return f_id

    # Base folder
    base_key = f"base:{base_folder_name}"
    if base_key not in cache:
        cache[base_key] = _get_or_create(base_folder_name, root_folder_id)
    base_id = cache[base_key]

    if destination == "by_year":
        year_key = f"year:{base_id}:{year_str}"
        if year_key in cache:
            return cache[year_key]
        y_id = _get_or_create(year_str, base_id)
        cache[year_key] = y_id
        return y_id

    if destination == "by_year_month":
        year_key = f"year:{base_id}:{year_str}"
        if year_key not in cache:
            cache[year_key] = _get_or_create(year_str, base_id)
        y_id = cache[year_key]

        month_key = f"month:{y_id}:{month_str}"
        if month_key in cache:
            return cache[month_key]
        m_id = _get_or_create(month_str, y_id)
        cache[month_key] = m_id
        return m_id

    return None


async def start_import_task(
    user_id: int,
    source_id: str,
    job_id: str,
    destination: str,
    root_folder_id: Optional[str],
    include_types: Optional[List[str]],
    skip_existing: bool,
    use_caption_as_name: bool,
    auto_sync: Optional[str]
):
    """Background worker that performs batch import with Phase 1 Counting, Phase 2 Indexing, and Phase 3 Previews."""
    import time
    import json
    folder_cache: Dict[str, str] = {}
    include_set = set(include_types) if include_types else None
    start_time = time.time()
    last_broadcast_time = 0.0

    _import_jobs[job_id] = {
        "job_id": job_id,
        "run_id": job_id,
        "user_id": user_id,
        "source_id": source_id,
        "status": "running",
        "phase": "counting",
        "total": 0,
        "processed": 0,
        "imported": 0,
        "skipped": 0,
        "errors": 0,
        "bytes_indexed": 0,
        "items_per_s": 0.0,
        "breakdown": {"photos": 0, "videos": 0, "documents": 0, "audio": 0, "voice_notes": 0},
        "current_file_name": None,
        "active_items": [],
        "eta_seconds": None,
        "error_message": None,
        "_control": "run"  # "run", "pause", "cancel"
    }

    # Persist initial ImportJob + SyncRun in DB
    source_label = "Telegram Channel"
    try:
        with SessionLocal() as db:
            src_row = db.query(ImportSource).filter(ImportSource.id == source_id).first()
            if src_row:
                source_label = src_row.title
            existing_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
            if not existing_job:
                db_job = ImportJob(
                    id=job_id,
                    user_id=user_id,
                    source_id=source_id,
                    status="running",
                    phase="counting",
                    total=0,
                    scanned=0,
                    indexed=0,
                    skipped=0,
                    failed=0,
                    bytes_indexed=0,
                    items_per_s=0.0,
                )
                db.add(db_job)
            existing_run = db.query(SyncRun).filter(SyncRun.id == job_id).first()
            if not existing_run:
                db.add(SyncRun(
                    id=job_id,
                    user_id=user_id,
                    source=source_label,
                    source_id=source_id,
                    type="import",
                    job_id=job_id,
                    started_at=datetime.now(timezone.utc),
                    status="running",
                    phase="counting",
                ))
            db.commit()
    except Exception as db_err:
        logger.warning(f"Could not persist initial ImportJob/SyncRun: {db_err}")

    try:
        # Phase A: Short DB session to read user/source configuration and existing records
        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            source = db.query(ImportSource).filter(ImportSource.id == source_id).first()
            if not user or not source:
                _import_jobs[job_id]["status"] = "failed"
                _import_jobs[job_id]["error_message"] = "User or source not found"
                await sse_manager.broadcast(user_id, "sync.failed", {
                    "type": "sync.failed",
                    "job_id": job_id,
                    "source_id": source_id,
                    "error": "User or source not found",
                })
                return

            source.status = "importing"
            if destination:
                source.destination = destination
            if root_folder_id:
                source.root_folder_id = root_folder_id
            source.use_caption_as_name = use_caption_as_name
            if auto_sync:
                source.auto_sync = auto_sync
            db.commit()

            tg_channel_id = source.tg_channel_id
            access_hash = source.access_hash
            source_title = source.title
            max_message_id = source.last_synced_message_id or 0

            # Existing messages in database to skip/deduplicate
            existing_records = {
                r[0]: r[1] for r in db.query(FileModel.tg_message_id, FileModel.id).filter(
                    FileModel.user_id == user.id,
                    FileModel.tg_channel_id == tg_channel_id,
                    FileModel.deleted_at == None
                ).all()
            }

            # Check existing document IDs to detect duplicates across sources
            doc_id_to_file_id = {
                r[0]: r[1] for r in db.query(FileModel.tg_document_id, FileModel.id).filter(
                    FileModel.user_id == user.id,
                    FileModel.tg_document_id != None,
                    FileModel.deleted_at == None
                ).all()
            }

        # Client connection (no DB session held!)
        client = await get_user_client(user)
        channel_peer = await get_channel_entity(client, user, tg_channel_id, access_hash)

        # -------------------------------------------------------------------
        # Phase 1: Counting - Use Telethon's total counts quickly
        # -------------------------------------------------------------------
        await sse_manager.broadcast(user_id, "sync.phase", {
            "type": "sync.phase",
            "job_id": job_id,
            "source_id": source_id,
            "phase": "counting",
        })

        total_in_channel = 0
        try:
            total_msgs = await client.get_messages(channel_peer, limit=0)
            total_in_channel = getattr(total_msgs, "total", 0) or 0
        except Exception as cnt_err:
            logger.debug(f"Quick message total count failed: {cnt_err}")

        breakdown_counts = {"photos": 0, "videos": 0, "documents": 0, "audio": 0, "voice_notes": 0}
        try:
            p_res = await client.get_messages(channel_peer, limit=0, filter=InputMessagesFilterPhotos)
            breakdown_counts["photos"] = getattr(p_res, "total", 0) or 0
            v_res = await client.get_messages(channel_peer, limit=0, filter=InputMessagesFilterVideo)
            breakdown_counts["videos"] = getattr(v_res, "total", 0) or 0
            d_res = await client.get_messages(channel_peer, limit=0, filter=InputMessagesFilterDocument)
            breakdown_counts["documents"] = getattr(d_res, "total", 0) or 0
            m_res = await client.get_messages(channel_peer, limit=0, filter=InputMessagesFilterMusic)
            breakdown_counts["audio"] = getattr(m_res, "total", 0) or 0
            vo_res = await client.get_messages(channel_peer, limit=0, filter=InputMessagesFilterVoice)
            breakdown_counts["voice_notes"] = getattr(vo_res, "total", 0) or 0
        except Exception as filter_err:
            logger.debug(f"Per-type filter count error: {filter_err}")

        media_sum = sum(breakdown_counts.values())
        effective_total = media_sum if media_sum > 0 else total_in_channel

        _import_jobs[job_id]["total"] = effective_total
        _import_jobs[job_id]["phase"] = "indexing"
        _import_jobs[job_id]["breakdown"] = breakdown_counts

        # Update DB with Phase 1 results
        try:
            with SessionLocal() as db:
                db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
                if db_job:
                    db_job.phase = "indexing"
                    db_job.total = effective_total
                    db_job.breakdown_json = json.dumps(breakdown_counts)
                db_run = db.query(SyncRun).filter(SyncRun.id == job_id).first()
                if db_run:
                    db_run.phase = "indexing"
                    db_run.total_count = effective_total
                db.commit()
        except Exception:
            pass

        # Emit sync.phase transition to indexing
        await sse_manager.broadcast(user_id, "sync.phase", {
            "type": "sync.phase",
            "job_id": job_id,
            "source_id": source_id,
            "phase": "indexing",
            "total": effective_total,
            "breakdown": breakdown_counts,
        })

        # -------------------------------------------------------------------
        # Phase 2: Indexing (metadata only, batches of 300)
        # -------------------------------------------------------------------
        base_folder_name = f"Imported from {source_title}"
        batch_file_records: List[FileModel] = []
        batch_part_records: List[FilePartModel] = []
        batch_sync_items: List[Dict[str, Any]] = []
        batch_thumb_ids: List[str] = []
        current_breakdown = {"photos": 0, "videos": 0, "documents": 0, "audio": 0, "voice_notes": 0}
        kind_totals = {"photo": 0, "video": 0, "document": 0, "audio": 0, "other": 0}

        async def flush_batch():
            nonlocal batch_file_records, batch_part_records, batch_sync_items, batch_thumb_ids, max_message_id
            if not batch_file_records and not batch_sync_items:
                return
            with SessionLocal() as s_db:
                if batch_file_records:
                    s_db.add_all(batch_file_records)
                if batch_part_records:
                    s_db.add_all(batch_part_records)
                src = s_db.query(ImportSource).filter(ImportSource.id == source_id).first()
                if src:
                    src.last_synced_message_id = max_message_id
                db_job = s_db.query(ImportJob).filter(ImportJob.id == job_id).first()
                if db_job:
                    db_job.scanned = _import_jobs[job_id]["processed"]
                    db_job.indexed = _import_jobs[job_id]["imported"]
                    db_job.skipped = _import_jobs[job_id]["skipped"]
                    db_job.failed = _import_jobs[job_id]["errors"]
                    db_job.bytes_indexed = _import_jobs[job_id]["bytes_indexed"]
                    db_job.items_per_s = _import_jobs[job_id]["items_per_s"]
                    db_job.last_message_id = max_message_id
                    db_job.current_file_name = _import_jobs[job_id]["current_file_name"]
                db_run = s_db.query(SyncRun).filter(SyncRun.id == job_id).first()
                if db_run:
                    db_run.synced_count = _import_jobs[job_id]["imported"]
                    db_run.skipped_count = _import_jobs[job_id]["skipped"]
                    db_run.failed_count = _import_jobs[job_id]["errors"]
                    db_run.bytes_total = _import_jobs[job_id]["bytes_indexed"]
                    db_run.photo_count = kind_totals["photo"]
                    db_run.video_count = kind_totals["video"]
                    db_run.document_count = kind_totals["document"]
                    db_run.audio_count = kind_totals["audio"]
                    db_run.other_count = kind_totals["other"]
                    db_run.items_per_s = _import_jobs[job_id]["items_per_s"]
                    db_run.eta_seconds = _import_jobs[job_id]["eta_seconds"]
                s_db.commit()

            if batch_sync_items:
                batch_insert_sync_items(batch_sync_items, batch_size=400)

            # Broadcast storage.changed so items appear LIVE in Drive & Photos while indexing!
            if batch_file_records:
                await sse_manager.broadcast(user_id, "storage.changed", {
                    "type": "storage.changed",
                    "action": "import_batch",
                    "source_id": source_id,
                    "count": len(batch_file_records),
                })

            # Enqueue thumbnails in batch to bounded worker queue (Priority 3 = IMPORT_BACKFILL)
            if batch_thumb_ids:
                try:
                    await enqueue_thumbnails_batch(batch_thumb_ids, priority=3)
                except Exception as thumb_err:
                    logger.debug(f"Failed to enqueue batch thumbnails: {thumb_err}")

            batch_file_records.clear()
            batch_part_records.clear()
            batch_sync_items.clear()
            batch_thumb_ids.clear()
            await asyncio.sleep(0.01)

        async for msg in client.iter_messages(channel_peer, reverse=True):
            # Check pause/cancel control
            while _import_jobs[job_id]["_control"] == "pause":
                _import_jobs[job_id]["status"] = "paused"
                await asyncio.sleep(0.5)

            if _import_jobs[job_id]["_control"] == "cancel":
                _import_jobs[job_id]["status"] = "cancelled"
                break

            _import_jobs[job_id]["status"] = "running"
            _import_jobs[job_id]["processed"] += 1
            max_message_id = max(max_message_id, msg.id)

            cat, mime, size, w, h, dur, doc_id = _categorize_message(msg)
            if not cat:
                continue

            if include_set and cat not in include_set:
                _import_jobs[job_id]["skipped"] += 1
                continue

            if msg.id in existing_records:
                if skip_existing:
                    _import_jobs[job_id]["skipped"] += 1
                    continue

            duplicate_of = None
            if doc_id and doc_id in doc_id_to_file_id:
                duplicate_of = doc_id_to_file_id[doc_id]

            filename = _get_filename_for_message(msg, cat, mime, use_caption_as_name=use_caption_as_name)
            _import_jobs[job_id]["current_file_name"] = filename

            msg_date = msg.date or datetime.now(timezone.utc)
            folder_id = _resolve_folder_path(
                db=None,
                user_id=user_id,
                base_folder_name=base_folder_name,
                destination=destination,
                msg_date=msg_date,
                root_folder_id=root_folder_id,
                cache=folder_cache
            )

            is_compressed_photo = (cat == "photos" and not bool(msg.document))
            tg_attrs = getattr(msg.document, "attributes", None) if msg.document else None
            canon_cat, canon_sub = classify(
                mime=mime,
                filename=filename,
                telegram_attributes=tg_attrs,
            )
            file_id = str(uuid.uuid4())

            file_record = FileModel(
                id=file_id,
                user_id=user_id,
                folder_id=folder_id,
                name=filename,
                size=size,
                mime_type=mime,
                category=canon_cat,
                subtype=canon_sub,
                sha256=None,
                tg_message_id=msg.id,
                tg_channel_id=tg_channel_id,
                tg_document_id=doc_id,
                is_encrypted=False,
                thumbnail_path=None,
                width=w,
                height=h,
                aspect_ratio=(w / h) if (w and h and h > 0) else None,
                duration_seconds=dur,
                has_thumbnail=False,
                thumbnail_status="pending",
                taken_at=msg_date,
                created_at=msg_date,
                source="imported",
                is_compressed_photo=is_compressed_photo,
                grouped_id=msg.grouped_id,
                description=msg.text or None,
                duplicate_of=duplicate_of,
                is_missing=False
            )
            batch_file_records.append(file_record)

            file_part = FilePartModel(
                id=str(uuid.uuid4()),
                file_id=file_id,
                part_index=0,
                tg_message_id=msg.id,
                part_size=size,
                part_sha256=None
            )
            batch_part_records.append(file_part)

            existing_records[msg.id] = file_id
            if doc_id:
                doc_id_to_file_id[doc_id] = file_id

            kind_bucket = canon_cat if canon_cat in ("photo", "video", "document", "audio") else "other"
            kind_totals[kind_bucket] = kind_totals.get(kind_bucket, 0) + 1
            batch_sync_items.append({
                "run_id": job_id,
                "user_id": user_id,
                "file_id": file_id,
                "file_ref": f"{tg_channel_id}:{msg.id}",
                "name": filename,
                "kind": canon_cat,
                "size": size,
                "status": "synced",
                "processed_at": datetime.now(timezone.utc),
            })

            # Keep bounded sliding window of <= 20 active/recent items in memory (no unbounded array)
            window = _import_jobs[job_id]["active_items"]
            window.insert(0, {
                "id": file_id,
                "run_id": job_id,
                "name": filename,
                "kind": canon_cat,
                "size": size,
                "status": "processing",
                "processed_at": datetime.now(timezone.utc).isoformat(),
            })
            if len(window) > 15:
                del window[15:]

            _import_jobs[job_id]["imported"] += 1
            _import_jobs[job_id]["bytes_indexed"] = _import_jobs[job_id].get("bytes_indexed", 0) + size
            if cat in current_breakdown:
                current_breakdown[cat] += 1

            if cat in ("photos", "videos"):
                batch_thumb_ids.append(file_id)

            # Throttle sync.counts broadcasts to at most 4 times per second (>= 0.25s)
            now_t = time.time()
            if now_t - last_broadcast_time >= 0.25:
                dt = now_t - start_time
                speed = _import_jobs[job_id]["imported"] / dt if dt > 0 else 0.0
                _import_jobs[job_id]["items_per_s"] = speed
                rem_items = max(0, effective_total - _import_jobs[job_id]["processed"])
                eta = rem_items / speed if speed > 0 else None
                _import_jobs[job_id]["eta_seconds"] = eta

                await sse_manager.broadcast(user_id, "sync.counts", {
                    "type": "sync.counts",
                    "job_id": job_id,
                    "run_id": job_id,
                    "source_id": source_id,
                    "source": source_title,
                    "sync_type": "import",
                    "phase": "indexing",
                    "total": effective_total,
                    "scanned": _import_jobs[job_id]["processed"],
                    "indexed": _import_jobs[job_id]["imported"],
                    "remaining": rem_items,
                    "skipped": _import_jobs[job_id]["skipped"],
                    "failed": _import_jobs[job_id]["errors"],
                    "bytes_indexed": _import_jobs[job_id]["bytes_indexed"],
                    "items_per_s": round(speed, 1),
                    "eta_seconds": round(eta, 1) if eta else None,
                    "breakdown": current_breakdown,
                    "current_file_name": filename,
                    "active_items": list(_import_jobs[job_id]["active_items"][:20]),
                })
                last_broadcast_time = now_t

            # Flush batch in 400 rows (between 300 and 500)
            if len(batch_file_records) >= 400:
                await flush_batch()

        # Flush any trailing records
        await flush_batch()

        # -------------------------------------------------------------------
        # Phase 3: Previews - Check thumbnails status
        # -------------------------------------------------------------------
        _import_jobs[job_id]["phase"] = "previews"
        await sse_manager.broadcast(user_id, "sync.phase", {
            "type": "sync.phase",
            "job_id": job_id,
            "source_id": source_id,
            "phase": "previews",
            "total": effective_total,
            "indexed": _import_jobs[job_id]["imported"],
        })

        # Update final source status in short session
        with SessionLocal() as db:
            src = db.query(ImportSource).filter(ImportSource.id == source_id).first()
            if src:
                src.last_synced_message_id = max_message_id
                src.last_synced_at = datetime.now(timezone.utc)
                src.status = "synced" if _import_jobs[job_id]["status"] != "cancelled" else "paused"

            db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
            if db_job:
                final_status = "completed" if _import_jobs[job_id]["status"] != "cancelled" else "cancelled"
                db_job.status = final_status
                db_job.phase = "done" if final_status == "completed" else "indexing"
                db_job.scanned = _import_jobs[job_id]["processed"]
                db_job.indexed = _import_jobs[job_id]["imported"]
                db_job.skipped = _import_jobs[job_id]["skipped"]
                db_job.failed = _import_jobs[job_id]["errors"]
                db_job.bytes_indexed = _import_jobs[job_id]["bytes_indexed"]

            db_run = db.query(SyncRun).filter(SyncRun.id == job_id).first()
            if db_run:
                final_status = "completed" if _import_jobs[job_id]["status"] != "cancelled" else "cancelled"
                db_run.status = final_status
                db_run.phase = "done" if final_status == "completed" else "indexing"
                db_run.finished_at = datetime.now(timezone.utc)
                db_run.total_count = max(effective_total, _import_jobs[job_id]["imported"])
                db_run.synced_count = _import_jobs[job_id]["imported"]
                db_run.skipped_count = _import_jobs[job_id]["skipped"]
                db_run.failed_count = _import_jobs[job_id]["errors"]
                db_run.bytes_total = _import_jobs[job_id]["bytes_indexed"]
                db_run.photo_count = kind_totals["photo"]
                db_run.video_count = kind_totals["video"]
                db_run.document_count = kind_totals["document"]
                db_run.audio_count = kind_totals["audio"]
                db_run.other_count = kind_totals["other"]
            db.commit()

        if _import_jobs[job_id]["status"] != "cancelled":
            _import_jobs[job_id]["status"] = "completed"
            _import_jobs[job_id]["phase"] = "done"
            _import_jobs[job_id]["active_items"] = []

            # Broadcast sync.done
            await sse_manager.broadcast(user_id, "sync.done", {
                "type": "sync.done",
                "job_id": job_id,
                "run_id": job_id,
                "source_id": source_id,
                "total": effective_total,
                "indexed": _import_jobs[job_id]["imported"],
                "skipped": _import_jobs[job_id]["skipped"],
                "failed": _import_jobs[job_id]["errors"],
                "bytes_indexed": _import_jobs[job_id]["bytes_indexed"],
            })

    except Exception as e:
        logger.error(f"Import job {job_id} failed: {e}", exc_info=True)
        _import_jobs[job_id]["status"] = "failed"
        _import_jobs[job_id]["error_message"] = str(e)
        try:
            with SessionLocal() as db:
                src = db.query(ImportSource).filter(ImportSource.id == source_id).first()
                if src:
                    src.status = "error"
                db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
                if db_job:
                    db_job.status = "failed"
                    db_job.error_message = str(e)
                db_run = db.query(SyncRun).filter(SyncRun.id == job_id).first()
                if db_run:
                    db_run.status = "failed"
                    db_run.finished_at = datetime.now(timezone.utc)
                    db_run.error_summary = str(e)
                db.commit()
        except Exception:
            pass

        await sse_manager.broadcast(user_id, "sync.failed", {
            "type": "sync.failed",
            "job_id": job_id,
            "source_id": source_id,
            "error": str(e),
        })


async def sync_channel_source(user: User, source: ImportSource, db: Optional[Session] = None) -> Dict[str, Any]:
    """Syncs new messages and marks missing messages without holding sessions across network calls."""
    import time

    run_id = str(uuid.uuid4())
    started_at = datetime.now(timezone.utc)
    with SessionLocal() as s_db:
        s_db.add(SyncRun(
            id=run_id,
            user_id=user.id,
            source=source.title,
            source_id=source.id,
            type="import",
            started_at=started_at,
            status="running",
            phase="indexing",
        ))
        s_db.commit()

    client = await get_user_client(user)
    channel_peer = await get_channel_entity(client, user, source.tg_channel_id, source.access_hash)

    last_id = source.last_synced_message_id or 0
    new_files_imported = 0
    bytes_total = 0
    kind_totals = {"photo": 0, "video": 0, "document": 0, "audio": 0, "other": 0}
    folder_cache: Dict[str, str] = {}
    base_folder_name = f"Imported from {source.title}"
    max_id = last_id
    last_broadcast_time = 0.0

    batch_file_records: List[FileModel] = []
    batch_part_records: List[FilePartModel] = []
    batch_sync_items: List[Dict[str, Any]] = []
    batch_thumb_ids: List[str] = []

    async def flush_sync_batch():
        nonlocal batch_file_records, batch_part_records, batch_sync_items, batch_thumb_ids
        if not batch_file_records and not batch_sync_items:
            return
        with SessionLocal() as s_db:
            if batch_file_records:
                s_db.add_all(batch_file_records)
            if batch_part_records:
                s_db.add_all(batch_part_records)
            s_db.commit()

        if batch_sync_items:
            batch_insert_sync_items(batch_sync_items, batch_size=400)

        if batch_thumb_ids:
            try:
                await enqueue_thumbnails_batch(batch_thumb_ids, priority=3)
            except Exception:
                pass
        batch_file_records.clear()
        batch_part_records.clear()
        batch_sync_items.clear()
        batch_thumb_ids.clear()

    # 1. Fetch existing message IDs in short session
    with SessionLocal() as s_db:
        existing_msg_ids = set(
            r[0] for r in s_db.query(FileModel.tg_message_id).filter(
                FileModel.user_id == user.id,
                FileModel.tg_channel_id == source.tg_channel_id,
                FileModel.deleted_at == None
            ).all()
        )

    # 2. Fetch newer messages from Telegram
    async for msg in client.iter_messages(channel_peer, min_id=last_id, reverse=True):
        max_id = max(max_id, msg.id)
        cat, mime, size, w, h, dur, doc_id = _categorize_message(msg)
        if not cat:
            continue

        if msg.id in existing_msg_ids:
            continue

        filename = _get_filename_for_message(msg, cat, mime, use_caption_as_name=source.use_caption_as_name)
        msg_date = msg.date or datetime.now(timezone.utc)
        folder_id = _resolve_folder_path(
            db=None,
            user_id=user.id,
            base_folder_name=base_folder_name,
            destination=source.destination,
            msg_date=msg_date,
            root_folder_id=source.root_folder_id,
            cache=folder_cache
        )

        file_id = str(uuid.uuid4())
        is_compressed_photo = (cat == "photos" and not bool(msg.document))
        tg_attrs = getattr(msg.document, "attributes", None) if msg.document else None
        canon_cat, canon_sub = classify(mime=mime, filename=filename, telegram_attributes=tg_attrs)

        file_record = FileModel(
            id=file_id,
            user_id=user.id,
            folder_id=folder_id,
            name=filename,
            size=size,
            mime_type=mime,
            category=canon_cat,
            subtype=canon_sub,
            sha256=None,
            tg_message_id=msg.id,
            tg_channel_id=source.tg_channel_id,
            tg_document_id=doc_id,
            is_encrypted=False,
            width=w,
            height=h,
            aspect_ratio=(w / h) if (w and h and h > 0) else None,
            duration_seconds=dur,
            has_thumbnail=False,
            thumbnail_status="pending",
            taken_at=msg_date,
            created_at=msg_date,
            source="imported",
            is_compressed_photo=is_compressed_photo,
            grouped_id=msg.grouped_id,
            description=msg.text or None,
            is_missing=False
        )
        batch_file_records.append(file_record)

        file_part = FilePartModel(
            id=str(uuid.uuid4()),
            file_id=file_id,
            part_index=0,
            tg_message_id=msg.id,
            part_size=size,
            part_sha256=None
        )
        batch_part_records.append(file_part)
        new_files_imported += 1
        bytes_total += size
        kind_bucket = canon_cat if canon_cat in ("photo", "video", "document", "audio") else "other"
        kind_totals[kind_bucket] += 1
        batch_sync_items.append({
            "run_id": run_id,
            "user_id": user.id,
            "file_id": file_id,
            "file_ref": f"{source.tg_channel_id}:{msg.id}",
            "name": filename,
            "kind": canon_cat,
            "size": size,
            "status": "synced",
            "processed_at": datetime.now(timezone.utc),
        })

        if cat in ("photos", "videos"):
            batch_thumb_ids.append(file_id)

        now_t = time.time()
        if now_t - last_broadcast_time >= 0.25:
            await sse_manager.broadcast(user.id, "sync.counts", {
                "type": "sync.counts",
                "run_id": run_id,
                "source_id": source.id,
                "source": source.title,
                "sync_type": "import",
                "phase": "indexing",
                "indexed": new_files_imported,
                "bytes_indexed": bytes_total,
                "current_file_name": filename,
            })
            last_broadcast_time = now_t

        if len(batch_file_records) >= 400:
            await flush_sync_batch()

    await flush_sync_batch()

    # 3. Deletion sweep: check existing imported records in batches of 100
    missing_files_flagged = 0
    with SessionLocal() as s_db:
        active_files = [
            (f.id, f.tg_message_id) for f in s_db.query(FileModel.id, FileModel.tg_message_id).filter(
                FileModel.user_id == user.id,
                FileModel.tg_channel_id == source.tg_channel_id,
                FileModel.deleted_at == None,
                FileModel.is_missing == False
            ).all()
        ]

    missing_ids: List[str] = []
    batch_size = 100
    for i in range(0, len(active_files), batch_size):
        chunk = active_files[i:i + batch_size]
        msg_ids = [tg_msg_id for fid, tg_msg_id in chunk if tg_msg_id]
        if not msg_ids:
            continue
        try:
            tg_msgs = await client.get_messages(channel_peer, ids=msg_ids)
            msg_map = {m.id: m for m in tg_msgs if m}
            for fid, tg_msg_id in chunk:
                tg_msg = msg_map.get(tg_msg_id)
                if not tg_msg or tg_msg.empty or (not tg_msg.media and not tg_msg.photo and not tg_msg.document):
                    missing_ids.append(fid)
                    missing_files_flagged += 1
        except Exception as sweep_err:
            logger.warning(f"Error checking deleted messages in batch: {sweep_err}")

    # Write missing status and update source checkpoint
    with SessionLocal() as s_db:
        if missing_ids:
            s_db.query(FileModel).filter(FileModel.id.in_(missing_ids)).update(
                {FileModel.is_missing: True}, synchronize_session=False
            )
        src = s_db.query(ImportSource).filter(ImportSource.id == source.id).first()
        if src:
            src.last_synced_message_id = max_id
            src.last_synced_at = datetime.now(timezone.utc)
            src.status = "synced"
            last_synced_at = src.last_synced_at
        else:
            last_synced_at = datetime.now(timezone.utc)
        db_run = s_db.query(SyncRun).filter(SyncRun.id == run_id).first()
        if db_run:
            db_run.status = "completed"
            db_run.phase = "done"
            db_run.finished_at = datetime.now(timezone.utc)
            db_run.total_count = new_files_imported
            db_run.synced_count = new_files_imported
            db_run.bytes_total = bytes_total
            db_run.photo_count = kind_totals["photo"]
            db_run.video_count = kind_totals["video"]
            db_run.document_count = kind_totals["document"]
            db_run.audio_count = kind_totals["audio"]
            db_run.other_count = kind_totals["other"]
        s_db.commit()

    await sse_manager.broadcast(user.id, "sync.done", {
        "type": "sync.done",
        "run_id": run_id,
        "source_id": source.id,
        "indexed": new_files_imported,
        "bytes_indexed": bytes_total,
    })

    return {
        "source_id": source.id,
        "new_files_imported": new_files_imported,
        "missing_files_flagged": missing_files_flagged,
        "last_synced_message_id": max_id,
        "last_synced_at": last_synced_at,
        "status": "success"
    }


def get_scan_job(job_id: str) -> Optional[Dict[str, Any]]:
    return _scan_jobs.get(job_id)


def get_import_job(job_id: str) -> Optional[Dict[str, Any]]:
    # In-memory first
    if job_id in _import_jobs:
        return _import_jobs[job_id]
    # Fallback to DB
    try:
        with SessionLocal() as db:
            db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
            if db_job:
                return {
                    "job_id": db_job.id,
                    "user_id": db_job.user_id,
                    "source_id": db_job.source_id,
                    "status": db_job.status,
                    "phase": db_job.phase,
                    "total": db_job.total,
                    "processed": db_job.scanned,
                    "imported": db_job.indexed,
                    "skipped": db_job.skipped,
                    "errors": db_job.failed,
                    "bytes_indexed": db_job.bytes_indexed,
                    "items_per_s": db_job.items_per_s,
                    "current_file_name": db_job.current_file_name,
                    "error_message": db_job.error_message,
                }
    except Exception:
        pass
    return None


def pause_import_job(job_id: str) -> bool:
    found = False
    if job_id in _import_jobs:
        _import_jobs[job_id]["_control"] = "pause"
        _import_jobs[job_id]["status"] = "paused"
        found = True
    try:
        with SessionLocal() as db:
            db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
            if db_job:
                db_job.status = "paused"
                db.commit()
                found = True
    except Exception:
        pass
    return found


def resume_import_job(job_id: str) -> bool:
    found = False
    if job_id in _import_jobs:
        _import_jobs[job_id]["_control"] = "run"
        _import_jobs[job_id]["status"] = "running"
        found = True
    try:
        with SessionLocal() as db:
            db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
            if db_job:
                db_job.status = "running"
                db.commit()
                found = True
    except Exception:
        pass
    return found


def cancel_import_job(job_id: str) -> bool:
    found = False
    if job_id in _import_jobs:
        _import_jobs[job_id]["_control"] = "cancel"
        _import_jobs[job_id]["status"] = "cancelled"
        found = True
    try:
        with SessionLocal() as db:
            db_job = db.query(ImportJob).filter(ImportJob.id == job_id).first()
            if db_job:
                db_job.status = "cancelled"
                db.commit()
                found = True
    except Exception:
        pass
    return found

