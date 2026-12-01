import time
from typing import Any, Dict, Optional, Tuple

class MetadataCache:
    """
    High-performance in-memory TTL read-through cache for listing endpoints
    (GET /photos, GET /folders, GET /files).
    Invalidated immediately on write operations (upload, import, delete, move, rename).
    """
    def __init__(self, default_ttl: float = 3.0):
        self.default_ttl = default_ttl
        # Map of cache_key -> (expires_at, data)
        self._cache: Dict[str, Tuple[float, Any]] = {}

    def get(self, key: str) -> Optional[Any]:
        entry = self._cache.get(key)
        if not entry:
            return None
        expires_at, data = entry
        if time.time() > expires_at:
            self._cache.pop(key, None)
            return None
        return data

    def set(self, key: str, data: Any, ttl: Optional[float] = None) -> None:
        duration = ttl if ttl is not None else self.default_ttl
        self._cache[key] = (time.time() + duration, data)

    def invalidate_user(self, user_id: int) -> None:
        prefix = f"u:{user_id}:"
        keys_to_del = [k for k in self._cache.keys() if k.startswith(prefix)]
        for k in keys_to_del:
            self._cache.pop(k, None)

    def invalidate_all(self) -> None:
        self._cache.clear()

metadata_cache = MetadataCache(default_ttl=3.0)
