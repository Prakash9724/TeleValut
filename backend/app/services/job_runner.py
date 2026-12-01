import asyncio
from datetime import datetime, timedelta, timezone
import json
import logging
import time
from typing import Any, Callable, Coroutine, Dict, List, Optional, Set
from telethon.errors import FloodWaitError
from app.database import SessionLocal
from app.models.job import Job
from app.services.sse_manager import sse_manager

logger = logging.getLogger("televault.job_runner")


def _ensure_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


# Priority definitions:
# 1 = USER_ACTION (highest)
# 2 = THUMBNAILS / PREVIEWS
# 3 = MAINTENANCE (integrity, mirror, index maintenance, caption sync, backfill)
PRIORITY_USER_ACTION = 1
PRIORITY_THUMBNAILS = 2
PRIORITY_MAINTENANCE = 3

JobHandlerType = Callable[[str, Dict[str, Any], Callable[[int, int], Coroutine[Any, Any, None]]], Coroutine[Any, Any, Any]]


class JobRunner:
    """
    Unified, persistent, priority-based background job runner for TeleVault.
    Enforces:
    - Zero DB sessions held across network/Telegram/disk operations (three-phase rule)
    - FloodWait-awareness with exponential backoff and retry_after scheduling
    - User-action throttling (pauses maintenance tasks while user uploads or previews)
    - Resumability across app restarts
    - Real-time SSE progress events
    """

    def __init__(self, concurrency: int = 3):
        self.concurrency = concurrency
        self._queue: Optional[asyncio.PriorityQueue] = None
        self._handlers: Dict[str, JobHandlerType] = {}
        self._workers: List[asyncio.Task] = []
        self._is_running = False
        self._last_user_activity_time: float = 0.0
        self._active_job_ids: Set[str] = set()
        self._lock: Optional[asyncio.Lock] = None

    def _get_queue(self) -> asyncio.PriorityQueue:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None

        if self._queue is None or (self._queue._loop is not None and loop is not None and self._queue._loop != loop):
            self._queue = asyncio.PriorityQueue()
        return self._queue

    def _get_lock(self) -> asyncio.Lock:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            loop = None

        if self._lock is None or (self._lock._loop is not None and loop is not None and self._lock._loop != loop):
            self._lock = asyncio.Lock()
        return self._lock

    def register_handler(self, job_type: str, handler: JobHandlerType):
        """Registers a coroutine handler for a specific job type."""
        self._handlers[job_type] = handler
        logger.info(f"Registered job handler for '{job_type}'")

    def record_user_activity(self):
        """Call whenever user initiates an upload, download, or heavy preview."""
        self._last_user_activity_time = time.time()

    def is_user_active(self, cooldown_seconds: float = 5.0) -> bool:
        """
        Federated user-activity throttling:
        Returns True if:
        1. User initiated high-priority upload/stream action recently (< cooldown_seconds)
        2. thumbnail_worker has active in-progress jobs or pending preview queue depth > 5
        3. import_manager has any active scanning or importing jobs
        """
        if (time.time() - self._last_user_activity_time) < cooldown_seconds:
            return True

        # Check thumbnail worker queue activity
        try:
            from app.services.thumbnail_worker import _queue as thumb_q, _in_progress_ids as thumb_active
            if thumb_active and len(thumb_active) > 0:
                return True
            if thumb_q and thumb_q.qsize() > 5:
                return True
        except Exception:
            pass

        # Check chat import activity
        try:
            from app.services.import_manager import _import_jobs
            for ij in _import_jobs.values():
                if ij.get("status") in ["running", "scanning"]:
                    return True
        except Exception:
            pass

        return False

    async def enqueue_job(
        self,
        user_id: int,
        job_type: str,
        payload: Optional[Dict[str, Any]] = None,
        priority: int = PRIORITY_MAINTENANCE,
        job_id: Optional[str] = None,
    ) -> str:
        """
        Creates or updates a persistent job in DB and queues it in memory.
        """
        payload_str = json.dumps(payload or {})
        now = datetime.now(timezone.utc)

        with SessionLocal() as db:
            if job_id:
                job = db.query(Job).filter(Job.id == job_id).first()
                if job:
                    job.status = "queued"
                    job.priority = priority
                    job.payload_json = payload_str
                    job.error = None
                    job.updated_at = now
                else:
                    job = Job(
                        id=job_id,
                        user_id=user_id,
                        type=job_type,
                        status="queued",
                        priority=priority,
                        payload_json=payload_str,
                        created_at=now,
                        updated_at=now,
                    )
                    db.add(job)
            else:
                job = Job(
                    user_id=user_id,
                    type=job_type,
                    status="queued",
                    priority=priority,
                    payload_json=payload_str,
                    created_at=now,
                    updated_at=now,
                )
                db.add(job)

            db.commit()
            db.refresh(job)
            final_job_id = job.id

        q = self._get_queue()
        # Item in PriorityQueue: (priority: int, timestamp: float, job_id: str)
        await q.put((priority, time.time(), final_job_id))
        logger.info(f"Enqueued job {final_job_id} of type '{job_type}' with priority {priority}")
        return final_job_id

    async def update_job_progress(self, job_id: str, progress: int, total: int):
        """Phase C short-session helper for real-time progress update."""
        user_id = None
        job_type = ""
        with SessionLocal() as db:
            job = db.query(Job).filter(Job.id == job_id).first()
            if job:
                job.progress = progress
                job.total = total
                job.updated_at = datetime.now(timezone.utc)
                db.commit()
                user_id = job.user_id
                job_type = job.type

        if user_id:
            pct = int((progress / total * 100)) if total > 0 else 0
            await sse_manager.broadcast(
                user_id,
                "job.progress",
                {
                    "job_id": job_id,
                    "type": job_type,
                    "progress": progress,
                    "total": total,
                    "percent": pct,
                },
            )

    async def cancel_jobs_by_type(self, job_type: str, user_id: Optional[int] = None) -> int:
        """Cancels queued or running jobs of a given type."""
        count = 0
        with SessionLocal() as db:
            q = db.query(Job).filter(Job.type == job_type, Job.status.in_(["queued", "running"]))
            if user_id is not None:
                q = q.filter(Job.user_id == user_id)
            for j in q.all():
                j.status = "cancelled"
                j.updated_at = datetime.now(timezone.utc)
                count += 1
            db.commit()
        return count

    async def _worker_loop(self, worker_index: int):
        logger.info(f"Job worker {worker_index} started")
        q = self._get_queue()

        while self._is_running:
            try:
                priority, _, job_id = await q.get()

                # User action throttling for maintenance tasks
                if priority >= PRIORITY_MAINTENANCE:
                    while self.is_user_active(cooldown_seconds=4.0) and self._is_running:
                        await asyncio.sleep(1.0)

                # Phase A: Short DB read & claim
                job_data = None
                with SessionLocal() as db:
                    job = db.query(Job).filter(Job.id == job_id).first()
                    if job:
                        # Check if scheduled in the future (e.g. FloodWait delay)
                        next_run = _ensure_utc(job.next_run_at)
                        now_utc = datetime.now(timezone.utc)
                        if next_run and next_run > now_utc:
                            remaining = (next_run - now_utc).total_seconds()
                            if remaining > 0:
                                # Re-queue for later
                                q.task_done()
                                await asyncio.sleep(min(remaining, 5.0))
                                await q.put((priority, time.time(), job_id))
                                continue

                        if job.status == "cancelled":
                            q.task_done()
                            continue

                        job.status = "running"
                        job.attempts += 1
                        job.updated_at = datetime.now(timezone.utc)
                        db.commit()
                        job_data = {
                            "id": job.id,
                            "user_id": job.user_id,
                            "type": job.type,
                            "payload": json.loads(job.payload_json or "{}"),
                            "attempts": job.attempts,
                            "max_attempts": job.max_attempts,
                        }

                if not job_data:
                    q.task_done()
                    continue

                handler = self._handlers.get(job_data["type"])
                if not handler:
                    logger.error(f"No handler registered for job type '{job_data['type']}'")
                    with SessionLocal() as db:
                        j = db.query(Job).filter(Job.id == job_id).first()
                        if j:
                            j.status = "failed"
                            j.error = f"No handler registered for job type '{job_data['type']}'"
                            db.commit()
                    q.task_done()
                    continue

                # Phase B: Execute without any DB session held
                progress_cb = lambda cur, tot: self.update_job_progress(job_id, cur, tot)
                result = None
                error_str = None
                flood_wait_sec = None

                try:
                    result = await handler(job_id, job_data["payload"], progress_cb)
                except FloodWaitError as fwe:
                    flood_wait_sec = fwe.seconds
                    error_str = f"Telegram FloodWaitError: retry after {fwe.seconds}s"
                    logger.warning(f"Job {job_id} encountered FloodWait: {fwe.seconds}s")
                except Exception as exc:
                    error_str = str(exc)
                    logger.exception(f"Job {job_id} failed with error: {exc}")

                # Phase C: Short DB write
                with SessionLocal() as db:
                    j = db.query(Job).filter(Job.id == job_id).first()
                    if j:
                        j.updated_at = datetime.now(timezone.utc)
                        if flood_wait_sec:
                            j.status = "queued"
                            j.retry_after = flood_wait_sec
                            j.next_run_at = datetime.now(timezone.utc) + timedelta(seconds=flood_wait_sec)
                            j.error = error_str
                            db.commit()
                            # Re-queue after sleep
                            asyncio.create_task(self._delay_requeue(job_id, priority, flood_wait_sec))
                        elif error_str:
                            if j.attempts < j.max_attempts:
                                j.status = "queued"
                                backoff = min(300, 2 ** j.attempts)
                                j.next_run_at = datetime.now(timezone.utc) + timedelta(seconds=backoff)
                                j.error = error_str
                                db.commit()
                                asyncio.create_task(self._delay_requeue(job_id, priority, backoff))
                            else:
                                j.status = "failed"
                                j.error = error_str
                                db.commit()
                                await sse_manager.broadcast(
                                    job_data["user_id"],
                                    "job.failed",
                                    {"job_id": job_id, "type": job_data["type"], "error": error_str},
                                )
                        else:
                            j.status = "completed"
                            j.error = None
                            j.result_json = json.dumps(result, default=str) if result is not None else None
                            db.commit()
                            await sse_manager.broadcast(
                                job_data["user_id"],
                                "job.done",
                                {"job_id": job_id, "type": job_data["type"], "result": result},
                            )

                q.task_done()
            except asyncio.CancelledError:
                break
            except Exception as e:
                logger.error(f"Unexpected error in job worker {worker_index}: {e}")
                await asyncio.sleep(1.0)

    async def _delay_requeue(self, job_id: str, priority: int, delay_seconds: float):
        await asyncio.sleep(delay_seconds)
        q = self._get_queue()
        await q.put((priority, time.time(), job_id))

    async def start(self):
        """Starts worker tasks and recovers pending/interrupted jobs from database."""
        if self._is_running:
            return
        self._is_running = True
        logger.info(f"Starting job runner with {self.concurrency} workers")

        # Recover pending / interrupted jobs
        try:
            with SessionLocal() as db:
                unresolved = (
                    db.query(Job)
                    .filter(Job.status.in_(["queued", "running"]))
                    .order_by(Job.priority.asc(), Job.created_at.asc())
                    .all()
                )
                q = self._get_queue()
                for j in unresolved:
                    j.status = "queued"
                    db.commit()
                    await q.put((j.priority, time.time(), j.id))
                logger.info(f"Recovered and enqueued {len(unresolved)} unfinished jobs from DB")
        except Exception as e:
            logger.error(f"Error during job recovery on startup: {e}")

        # Spawn workers
        for i in range(self.concurrency):
            t = asyncio.create_task(self._worker_loop(i + 1))
            self._workers.append(t)

    async def stop(self):
        """Gracefully cancels workers and waits for them to terminate."""
        self._is_running = False
        for w in self._workers:
            w.cancel()
        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
        self._workers.clear()
        logger.info("Job runner stopped")


# Global singleton instance
job_runner = JobRunner(concurrency=3)
