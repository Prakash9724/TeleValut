import asyncio
from datetime import datetime, timedelta, timezone
import logging
import os
import shutil
import tempfile
import time
from typing import Any, Dict, List, Optional, Set
import aiofiles
from telethon.tl.types import PhotoStrippedSize
from sqlalchemy import func, or_
from app.config import get_settings
from app.database import SessionLocal
from app.models.file import File as FileModel
from app.models.user import User
from app.services.download_manager import DownloadPriority, download_manager
from app.services.telegram_client import (
    get_channel_entity,
    get_user_client_from_session,
    resolve_channel_peer,
)
from app.services.thumbnail_generator import generate_thumbnails, get_thumbnail_path

logger = logging.getLogger("televault.thumbnail_worker")
settings = get_settings()

# Single bounded worker queue using PriorityQueue: (priority: int, timestamp: float, file_id: str)
# Priority: 1 = USER_PREVIEW, 2 = VISIBLE_THUMBNAILS, 3 = IMPORT_BACKFILL
_queue: Optional[asyncio.PriorityQueue] = None
_workers: List[asyncio.Task] = []
_sweep_task: Optional[asyncio.Task] = None
_queued_or_active_ids: Set[str] = set()
_in_progress_ids: Set[str] = set()
_lock: Optional[asyncio.Lock] = None


def _get_queue() -> asyncio.PriorityQueue:
    global _queue
    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    if _queue is None or (_queue._loop is not None and current_loop is not None and _queue._loop != current_loop):
        _queue = asyncio.PriorityQueue()
    return _queue


def _get_lock() -> asyncio.Lock:
    global _lock
    try:
        current_loop = asyncio.get_running_loop()
    except RuntimeError:
        current_loop = None

    if _lock is None or (_lock._loop is not None and current_loop is not None and _lock._loop != current_loop):
        _lock = asyncio.Lock()
    return _lock


async def enqueue_thumbnail(file_id: str, priority: int = 3) -> bool:
    """Enqueues a file for thumbnail processing with priority ordering."""
    lock = _get_lock()
    async with lock:
        if file_id in _in_progress_ids:
            return False
        if file_id in _queued_or_active_ids and priority >= 3:
            return False
        _queued_or_active_ids.add(file_id)

    q = _get_queue()
    await q.put((priority, time.time(), file_id))
    return True


async def enqueue_thumbnails_batch(file_ids: List[str], priority: int = 3) -> int:
    """Enqueues multiple files in batch without spawning separate tasks."""
    count = 0
    for fid in file_ids:
        if await enqueue_thumbnail(fid, priority=priority):
            count += 1
    return count


async def schedule_thumbnail_generation(
    file_id: str,
    local_path: Optional[str] = None,
    priority: int = 2
):
    """
    Public entry point to queue thumbnail generation.
    If local_path exists, processes locally in thread pool; otherwise enqueues for worker pool.
    """
    if local_path and os.path.exists(local_path):
        asyncio.create_task(asyncio.to_thread(_process_local_file_sync, file_id, local_path))
    else:
        await enqueue_thumbnail(file_id, priority=priority)


def _process_local_file_sync(file_id: str, local_path: str, mime_type: Optional[str] = None):
    """Processes a local file synchronously in a worker thread following Phase A -> B -> C."""
    # Phase A: Short read
    mime = mime_type
    with SessionLocal() as db:
        f = db.query(FileModel).filter(FileModel.id == file_id).first()
        if not f:
            return
        if not mime:
            mime = f.mime_type
        f.thumbnail_status = "processing"
        f.thumbnail_attempts = (f.thumbnail_attempts or 0) + 1
        db.commit()

    # Phase B: NO DB session open
    success = False
    meta = {}
    err_str = None
    try:
        meta = generate_thumbnails(local_path, file_id, mime)
        success = True
    except Exception as e:
        err_str = str(e)
        logger.error(f"Local thumbnail generation failed for {file_id}: {e}")

    # Phase C: Short write
    with SessionLocal() as db:
        f = db.query(FileModel).filter(FileModel.id == file_id).first()
        if f:
            if success:
                for k, v in meta.items():
                    if hasattr(f, k) and v is not None:
                        setattr(f, k, v)
                f.thumbnail_status = meta.get("thumbnail_status", "ready")
                f.has_thumbnail = meta.get("has_thumbnail", True)
                f.thumbnail_last_error = None
                f.thumbnail_next_retry_at = None
                db.commit()

                # Broadcast thumbnail.ready
                try:
                    from app.services.sse_manager import sse_manager
                    import asyncio
                    sizes_ready = ["tiny", "sm", "md"] if f.has_thumbnail else []
                    loop = None
                    try:
                        loop = asyncio.get_running_loop()
                    except RuntimeError:
                        pass
                    if loop and loop.is_running():
                        asyncio.run_coroutine_threadsafe(
                            sse_manager.broadcast(
                                f.user_id,
                                "thumbnail.ready",
                                {
                                    "type": "thumbnail.ready",
                                    "file_id": f.id,
                                    "size": "sm",
                                    "sizes": sizes_ready,
                                    "tiny_data_uri": getattr(f, "tiny_data_uri", None),
                                    "width": getattr(f, "width", None),
                                    "height": getattr(f, "height", None),
                                    "blurhash": getattr(f, "blurhash", None),
                                }
                            ),
                            loop
                        )
                except Exception as sse_err:
                    logger.debug(f"Local thumbnail ready broadcast error: {sse_err}")
            else:
                f.thumbnail_status = "failed"
                f.thumbnail_last_error = err_str[:500] if err_str else "Unknown error"
                delay = min(3600, (2 ** (f.thumbnail_attempts or 1)) * 10)
                f.thumbnail_next_retry_at = datetime.now(timezone.utc) + timedelta(seconds=delay)
            db.commit()


async def process_telegram_file_thumbnails(file_id: str, priority_level: int = 3):
    """
    Core thumbnail extraction pipeline strictly separated into:
    Phase A: Short session - read file & user credentials, commit/close immediately.
    Phase B: NO session open - download media via download_manager, Pillow/ffmpeg derive webp.
    Phase C: Short session - write derived metadata, commit/close immediately.
    """
    # ==================== PHASE A: Short Read ====================
    file_info = None
    with SessionLocal() as db:
        f = db.query(FileModel).filter(FileModel.id == file_id).first()
        if not f:
            return
        if f.thumbnail_status == "ready" and (not f.has_thumbnail or get_thumbnail_path(f.id, "sm")):
            return
        if (f.thumbnail_attempts or 0) >= 5:
            logger.info(f"Skipping {file_id}: max attempts reached (5)")
            return

        now = datetime.now(timezone.utc)
        if f.thumbnail_next_retry_at and f.thumbnail_next_retry_at.replace(tzinfo=timezone.utc) > now:
            logger.debug(f"Skipping {file_id}: backoff retry scheduled at {f.thumbnail_next_retry_at}")
            return

        user = db.query(User).filter(User.id == f.user_id).first()
        if not user or not user.session_encrypted:
            return

        f.thumbnail_status = "processing"
        f.thumbnail_attempts = (f.thumbnail_attempts or 0) + 1
        db.commit()

        # Extract all needed fields to Python primitives
        file_info = {
            "id": f.id,
            "user_id": user.id,
            "session_encrypted": user.session_encrypted,
            "tg_channel_id": f.tg_channel_id or user.storage_channel_id,
            "tg_message_id": f.tg_message_id,
            "mime_type": f.mime_type,
            "name": f.name,
            "attempts": f.thumbnail_attempts,
        }
    # Session is completely closed and connection returned to pool here!

    # ==================== PHASE B: NO DB Session Open ====================
    success = False
    meta = {}
    last_error = None
    temp_dir = tempfile.mkdtemp(prefix=f"tv_thumb_{file_id}_")

    try:
        # 1. Connect to Telegram via cached client using decrypted session
        client = await get_user_client_from_session(file_info["user_id"], file_info["session_encrypted"])
        channel_peer = await resolve_channel_peer(client, file_info["tg_channel_id"])

        # 2. Fetch message
        msg = await client.get_messages(channel_peer, ids=file_info["tg_message_id"])
        if not msg or not msg.media:
            raise ValueError(f"Message {file_info['tg_message_id']} media not found in Telegram")

        # 3. Download media using DownloadManager (priority + semaphore + single-flight)
        dl_priority = (
            DownloadPriority.USER_PREVIEW if priority_level == 1
            else DownloadPriority.VISIBLE_THUMBNAILS if priority_level == 2
            else DownloadPriority.BACKFILL
        )

        async def _download_action():
            downloaded_dest = None
            mime = (file_info.get("mime_type") or "").lower()

            # 1. Fast-Path: Photos (choose PhotoSize ~320px)
            if getattr(msg, "photo", None) and getattr(msg.photo, "sizes", None):
                valid_sizes = [
                    s for s in msg.photo.sizes
                    if not isinstance(s, PhotoStrippedSize) and getattr(s, "w", 0) > 0
                ]
                if valid_sizes:
                    chosen = min(valid_sizes, key=lambda s: abs(max(getattr(s, "w", 0), getattr(s, "h", 0)) - 320))
                    thumb_dest = os.path.join(temp_dir, "fast_photo.jpg")
                    try:
                        downloaded_dest = await client.download_media(chosen, file=thumb_dest)
                    except Exception as pe:
                        logger.debug(f"Direct photo size download failed, falling back: {pe}")
                        try:
                            downloaded_dest = await client.download_media(msg, file=thumb_dest, thumb=getattr(chosen, "type", -1))
                        except Exception:
                            pass

            # 2. Fast-Path: Documents & Videos with native Telegram thumbs (~10-30KB)
            if (not downloaded_dest or not os.path.exists(downloaded_dest)) and getattr(msg, "document", None) and getattr(msg.document, "thumbs", None):
                try:
                    thumb_dest = os.path.join(temp_dir, "tg_thumb.jpg")
                    downloaded_dest = await client.download_media(msg, file=thumb_dest, thumb=-1)
                except Exception as te:
                    logger.debug(f"Failed to fetch native TG thumbnail: {te}")

            # 3. Fallback:
            if not downloaded_dest or not os.path.exists(downloaded_dest):
                if mime.startswith("video/"):
                    # For videos without native thumbs: stream only first 3MB chunk instead of whole file
                    temp_video = os.path.join(temp_dir, "video_head.mp4")
                    chunk_limit = 3 * 1024 * 1024
                    downloaded_bytes = 0
                    try:
                        async with aiofiles.open(temp_video, "wb") as f_out:
                            async for chunk in client.iter_download(msg.media, offset=0, limit=chunk_limit, chunk_size=512 * 1024):
                                await f_out.write(chunk)
                                downloaded_bytes += len(chunk)
                                if downloaded_bytes >= chunk_limit:
                                    break
                        if os.path.exists(temp_video) and os.path.getsize(temp_video) > 1024:
                            downloaded_dest = temp_video
                    except Exception as ve:
                        logger.warning(f"Video chunk stream failed: {ve}")

                elif mime.startswith("image/"):
                    # For images without thumbs: limit download to 25MB
                    file_size = getattr(getattr(msg, "file", None), "size", 0) or 0
                    if file_size <= 25 * 1024 * 1024:
                        target_dest = os.path.join(temp_dir, file_info["name"] or "media.bin")
                        downloaded_dest = await client.download_media(msg, file=target_dest)
                    else:
                        logger.warning(f"Skipping download of oversized image: {file_size} bytes")

            return downloaded_dest

        # Execute download with concurrency limit and priority
        dl_key = f"thumb_dl:{file_info['tg_channel_id']}:{file_info['tg_message_id']}"
        downloaded_path = await download_manager.execute_download(
            key=dl_key,
            download_coro_fn=_download_action,
            priority=dl_priority
        )

        if downloaded_path and os.path.exists(downloaded_path):
            # 4. CPU/Image processing: Run Pillow / FFmpeg in thread pool
            meta = await asyncio.to_thread(
                generate_thumbnails,
                downloaded_path,
                file_info["id"],
                file_info["mime_type"]
            )
            success = True
        else:
            # File has no thumbnail capability (e.g. document/archive without native thumbs)
            meta = {
                "has_thumbnail": False,
                "thumbnail_status": "ready",
            }
            success = True

    except Exception as e:
        last_error = str(e)
        logger.warning(f"Thumbnail generation error for {file_id} (attempt {file_info['attempts']}): {e}")
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)

    # ==================== PHASE C: Short Write ====================
    with SessionLocal() as db:
        f = db.query(FileModel).filter(FileModel.id == file_id).first()
        if f:
            if success:
                for k, v in meta.items():
                    if hasattr(f, k) and v is not None:
                        setattr(f, k, v)
                f.thumbnail_status = meta.get("thumbnail_status", "ready")
                f.has_thumbnail = meta.get("has_thumbnail", True)
                f.thumbnail_last_error = None
                f.thumbnail_next_retry_at = None
                db.commit()

                # Broadcast thumbnail.ready
                try:
                    from app.services.sse_manager import sse_manager
                    sizes_ready = ["tiny", "sm", "md"] if f.has_thumbnail else []
                    asyncio.create_task(sse_manager.broadcast(
                        file_info["user_id"],
                        "thumbnail.ready",
                        {
                            "type": "thumbnail.ready",
                            "file_id": f.id,
                            "size": "sm",
                            "sizes": sizes_ready,
                            "tiny_data_uri": getattr(f, "tiny_data_uri", None),
                            "width": getattr(f, "width", None),
                            "height": getattr(f, "height", None),
                            "blurhash": getattr(f, "blurhash", None),
                        }
                    ))
                except Exception as sse_err:
                    logger.debug(f"Thumbnail ready broadcast error: {sse_err}")
            else:
                f.thumbnail_status = "failed"
                f.thumbnail_last_error = (last_error or "Unknown failure")[:500]
                # Exponential backoff: 2^attempts * 10 seconds (e.g. 20s, 40s, 80s, 160s, 320s)
                delay_sec = min(3600, (2 ** file_info["attempts"]) * 10)
                f.thumbnail_next_retry_at = datetime.now(timezone.utc) + timedelta(seconds=delay_sec)
                db.commit()
    # Session is completely closed and connection returned to pool here!


async def _worker_loop(worker_id: int):
    """Infinite loop for a dedicated thumbnail queue worker."""
    q = _get_queue()
    while True:
        try:
            priority, ts, file_id = await q.get()
            _in_progress_ids.add(file_id)
            try:
                await process_telegram_file_thumbnails(file_id, priority_level=priority)
            finally:
                _in_progress_ids.discard(file_id)
                lock = _get_lock()
                async with lock:
                    _queued_or_active_ids.discard(file_id)
                q.task_done()
        except asyncio.CancelledError:
            break
        except Exception as e:
            logger.error(f"[Thumbnail Worker {worker_id}] Unhandled error: {e}")
            await asyncio.sleep(0.5)


def start_thumbnail_workers(sweep: bool = True):
    """Initializes the background worker pool and triggers recovery sweep."""
    global _workers, _sweep_task
    if _workers:
        return

    num_workers = getattr(settings, "THUMBNAIL_WORKERS", 4) or 4
    logger.info(f"Starting {num_workers} background thumbnail workers...")
    for i in range(num_workers):
        t = asyncio.create_task(_worker_loop(i + 1), name=f"thumbnail_worker_{i + 1}")
        _workers.append(t)

    # Trigger recovery sweep on startup if enabled
    if sweep:
        _sweep_task = asyncio.create_task(sweep_and_enqueue_pending_and_failed())


async def stop_thumbnail_workers():
    """Cancels and shuts down background thumbnail workers."""
    global _workers, _sweep_task, _queue, _lock
    if _sweep_task and not _sweep_task.done():
        _sweep_task.cancel()
    _sweep_task = None

    for t in _workers:
        t.cancel()
    if _workers:
        await asyncio.gather(*_workers, return_exceptions=True)
    _workers.clear()
    _in_progress_ids.clear()
    _queued_or_active_ids.clear()
    _queue = None
    _lock = None


async def sweep_and_enqueue_pending_and_failed() -> int:
    """Finds pending, failed, or interrupted items and enqueues them."""
    now = datetime.now(timezone.utc)
    file_ids: List[str] = []

    # Phase A: Short read
    with SessionLocal() as db:
        # Files that failed due to QueuePool timeout or are pending
        query = db.query(FileModel.id).filter(
            FileModel.deleted_at == None,
            FileModel.thumbnail_status != "ready",
            or_(
                FileModel.thumbnail_attempts == None,
                FileModel.thumbnail_attempts < 5
            ),
            or_(
                FileModel.thumbnail_next_retry_at == None,
                FileModel.thumbnail_next_retry_at <= now
            )
        )
        file_ids = [r[0] for r in query.limit(1000).all()]

    if file_ids:
        logger.info(f"Thumbnail sweep: enqueuing {len(file_ids)} pending/failed files for derivation")
        return await enqueue_thumbnails_batch(file_ids, priority=3)
    return 0


def get_thumbnail_status_counts() -> Dict[str, Any]:
    """Returns exact counts of pending, processing, ready, and failed thumbnails."""
    counts = {"pending": 0, "processing": 0, "ready": 0, "failed": 0}
    with SessionLocal() as db:
        rows = db.query(
            FileModel.thumbnail_status,
            func.count(FileModel.id)
        ).filter(FileModel.deleted_at == None).group_by(FileModel.thumbnail_status).all()
        for status_val, count in rows:
            if status_val in counts:
                counts[status_val] = count

    q = _get_queue()
    return {
        **counts,
        "queue_size": q.qsize(),
        "in_progress": len(_in_progress_ids),
        "active_workers": len(_workers),
        "worker_limit": getattr(settings, "THUMBNAIL_WORKERS", 4),
    }


def retry_all_failed_thumbnails() -> int:
    """Resets attempts on all failed files and enqueues them for regeneration."""
    updated = 0
    with SessionLocal() as db:
        updated = db.query(FileModel).filter(
            FileModel.deleted_at == None,
            FileModel.thumbnail_status == "failed"
        ).update({
            FileModel.thumbnail_status: "pending",
            FileModel.thumbnail_attempts: 0,
            FileModel.thumbnail_last_error: None,
            FileModel.thumbnail_next_retry_at: None
        }, synchronize_session=False)
        db.commit()

    try:
        loop = asyncio.get_running_loop()
        loop.create_task(sweep_and_enqueue_pending_and_failed())
    except RuntimeError:
        pass
    return updated


# Backwards compatibility helpers
def get_backfill_status() -> dict:
    return get_thumbnail_status_counts()


async def run_backfill_job(user_id: int):
    with SessionLocal() as db:
        files = db.query(FileModel.id).filter(
            FileModel.user_id == user_id,
            FileModel.deleted_at == None,
            FileModel.thumbnail_status != "ready"
        ).all()
        fids = [f[0] for f in files]
    await enqueue_thumbnails_batch(fids, priority=3)
