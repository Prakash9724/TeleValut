"""
Global SSE (Server-Sent Events) Manager for TeleVault.

Provides typed, ordered events with:
  - Incrementing integer event IDs for Last-Event-ID resume
  - Ring buffer (last 500 events per user) for replaying missed events on reconnect
  - Heartbeat every 15 seconds
  - Proper SSE wire format with id:/event:/data: fields

Usage:
    from app.services.sse_manager import sse_manager
    await sse_manager.broadcast(user_id, "upload.progress", {"upload_id": "abc", ...})
"""

import asyncio
import json
import logging
import time
from collections import deque
from typing import Any, Deque, Dict, Optional, Set, Tuple

logger = logging.getLogger("televault.sse")

# Supported event type prefixes for validation (loosely; we allow anything through)
KNOWN_EVENT_TYPES = frozenset({
    "upload.stage",
    "upload.progress",
    "upload.done",
    "upload.failed",
    "sync.counts",
    "sync.phase",
    "sync.done",
    "sync.failed",
    "thumbnail.progress",
    "thumbnail.ready",
    "storage.changed",
    "job.progress",
    "job.done",
    "job.failed",
    "audit.event",
    "index.checkpoint",
    "index.rebuild.progress",
    "caption.sync.progress",
    "integrity.progress",
    "integrity.problem",
    "integrity.resolved",
    "mirror.progress",
    "mirror.failed",
    "mirror.completed",
    "mirror.verified",
    "mirror.paused",
})

# Ring buffer capacity per user
_RING_BUFFER_SIZE = 500

# Heartbeat interval in seconds
HEARTBEAT_INTERVAL = 15.0


class _UserChannel:
    """Per-user event channel with ring buffer and subscriber queues."""

    __slots__ = ("_next_id", "_ring", "_subscribers")

    def __init__(self):
        self._next_id: int = 1
        # Ring buffer stores (event_id, event_type, data_json_str) tuples
        self._ring: Deque[Tuple[int, str, str]] = deque(maxlen=_RING_BUFFER_SIZE)
        self._subscribers: Set[asyncio.Queue] = set()

    def allocate_id(self) -> int:
        eid = self._next_id
        self._next_id += 1
        return eid

    def push_ring(self, event_id: int, event_type: str, data_json: str):
        self._ring.append((event_id, event_type, data_json))

    def replay_since(self, last_event_id: int):
        """Yield (event_id, event_type, data_json) for events after last_event_id."""
        for eid, etype, data in self._ring:
            if eid > last_event_id:
                yield eid, etype, data


class SSEManager:
    """
    Global singleton that fans out typed SSE events to per-user subscriber queues.
    Thread-safe for the asyncio event loop (single-threaded async).
    """

    def __init__(self):
        self._channels: Dict[int, _UserChannel] = {}

    def _ensure_channel(self, user_id: int) -> _UserChannel:
        if user_id not in self._channels:
            self._channels[user_id] = _UserChannel()
        return self._channels[user_id]

    # ------------------------------------------------------------------
    # Subscription management
    # ------------------------------------------------------------------

    def subscribe(self, user_id: int) -> asyncio.Queue:
        """Create and return a queue for a new SSE listener."""
        ch = self._ensure_channel(user_id)
        q: asyncio.Queue = asyncio.Queue(maxsize=500)
        ch._subscribers.add(q)
        return q

    def unsubscribe(self, user_id: int, q: asyncio.Queue):
        ch = self._channels.get(user_id)
        if ch:
            ch._subscribers.discard(q)
            # Garbage-collect channel if no subscribers and ring empty
            if not ch._subscribers and not ch._ring:
                self._channels.pop(user_id, None)

    # ------------------------------------------------------------------
    # Broadcasting
    # ------------------------------------------------------------------

    async def broadcast(self, user_id: int, event_type: str, data: dict):
        """
        Broadcast an event to all subscribers for `user_id`.

        Args:
            user_id:    Target user's DB id.
            event_type: SSE event name, e.g. "upload.progress".
            data:       Dict payload serialized to JSON in the `data:` field.
        """
        ch = self._ensure_channel(user_id)
        event_id = ch.allocate_id()
        data_json = json.dumps(data, default=str)

        # Store in ring buffer for replay
        ch.push_ring(event_id, event_type, data_json)

        # Format the SSE frame: "id: N\nevent: type\ndata: {...}\n\n"
        # We push the pre-formatted string to queues for efficiency
        frame = f"id: {event_id}\nevent: {event_type}\ndata: {data_json}\n\n"

        for q in list(ch._subscribers):
            try:
                q.put_nowait(frame)
            except asyncio.QueueFull:
                # Drop oldest if full so subscriber doesn't stall the broadcaster
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
                try:
                    q.put_nowait(frame)
                except asyncio.QueueFull:
                    pass

    # ------------------------------------------------------------------
    # Replay for reconnecting clients
    # ------------------------------------------------------------------

    def replay(self, user_id: int, last_event_id: int):
        """
        Yield pre-formatted SSE frames for events after `last_event_id`.
        Used by the /events endpoint when a client sends Last-Event-ID.
        """
        ch = self._channels.get(user_id)
        if not ch:
            return
        for eid, etype, data_json in ch.replay_since(last_event_id):
            yield f"id: {eid}\nevent: {etype}\ndata: {data_json}\n\n"


# ---------------------------------------------------------------------------
# Module-level singleton
# ---------------------------------------------------------------------------
sse_manager = SSEManager()
