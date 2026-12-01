import asyncio
import logging
from enum import IntEnum
from typing import Any, Dict, Optional
from fastapi import HTTPException
from telethon.errors import FloodWaitError
from app.services.disk_cache import disk_cache

logger = logging.getLogger("televault.download_manager")


class DownloadPriority(IntEnum):
    USER_PREVIEW = 1
    VISIBLE_THUMBNAILS = 2
    PREFETCH = 3
    BACKFILL = 4


class DownloadManager:
    def __init__(self, concurrency_limit: int = 4):
        self.concurrency_limit = concurrency_limit
        self._semaphore: Optional[asyncio.Semaphore] = None
        self._calls: Dict[str, dict] = {}
        self._lock: Optional[asyncio.Lock] = None

    def _get_lock(self) -> asyncio.Lock:
        try:
            current_loop = asyncio.get_running_loop()
        except RuntimeError:
            current_loop = None
        if self._lock is None or (self._lock._loop is not None and current_loop is not None and self._lock._loop != current_loop):
            self._lock = asyncio.Lock()
        return self._lock

    def _get_semaphore(self) -> asyncio.Semaphore:
        try:
            current_loop = asyncio.get_running_loop()
        except RuntimeError:
            current_loop = None
        if self._semaphore is None or (self._semaphore._loop is not None and current_loop is not None and self._semaphore._loop != current_loop):
            self._semaphore = asyncio.Semaphore(self.concurrency_limit)
        return self._semaphore

    async def execute_download(
        self,
        key: str,
        download_coro_fn,
        priority: DownloadPriority = DownloadPriority.USER_PREVIEW
    ) -> str:
        """
        Executes download with disk LRU cache lookup, priority,
        concurrency semaphore, and single-flight deduplication via asyncio.Event.
        """
        # 1. Check disk LRU cache first
        cached = disk_cache.get(key)
        if cached:
            return cached

        # 2. Single-flight deduplication
        async with self._get_lock():
            if key in self._calls:
                call = self._calls[key]
                wait = True
            else:
                call = {
                    "event": asyncio.Event(),
                    "val": None,
                    "err": None,
                }
                self._calls[key] = call
                wait = False

        if wait:
            await call["event"].wait()
            if call["err"] is not None:
                raise call["err"]
            return call["val"]

        # 3. We are the active fetcher
        try:
            async with self._get_semaphore():
                result_path = await download_coro_fn()
                # Persist to disk cache
                cached_path = disk_cache.put(key, result_path)
                call["val"] = cached_path
                return cached_path
        except FloodWaitError as fwe:
            err = HTTPException(
                status_code=429,
                detail=f"Telegram FloodWait: please retry in {fwe.seconds} seconds"
            )
            call["err"] = err
            raise err
        except Exception as e:
            call["err"] = e
            raise e
        finally:
            call["event"].set()
            async with self._get_lock():
                self._calls.pop(key, None)


download_manager = DownloadManager(concurrency_limit=4)
