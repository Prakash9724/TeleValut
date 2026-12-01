import os
import time
import json
import shutil
import logging
from typing import Dict, Optional
from app.config import BASE_DIR

logger = logging.getLogger("televault.disk_cache")

CACHE_DIR = os.path.join(BASE_DIR, "data", "cache")
MAX_CACHE_BYTES = 5 * 1024 * 1024 * 1024  # 5 GB default LRU limit
INDEX_FILE = os.path.join(CACHE_DIR, "cache_index.json")


class DiskLruCache:
    def __init__(self, cache_dir: str = CACHE_DIR, max_bytes: int = MAX_CACHE_BYTES):
        self.cache_dir = cache_dir
        self.max_bytes = max_bytes
        self.index: Dict[str, dict] = {}  # key -> {path, size, last_accessed}
        os.makedirs(self.cache_dir, exist_ok=True)
        self._load_index()

    def _load_index(self):
        if os.path.exists(INDEX_FILE):
            try:
                with open(INDEX_FILE, "r", encoding="utf-8") as f:
                    self.index = json.load(f)
            except Exception:
                self.index = {}
        # Prune missing entries
        for key in list(self.index.keys()):
            p = self.index[key].get("path")
            if not p or not os.path.exists(p):
                del self.index[key]

    def _save_index(self):
        try:
            with open(INDEX_FILE, "w", encoding="utf-8") as f:
                json.dump(self.index, f)
        except Exception as e:
            logger.debug(f"Failed to persist cache index: {e}")

    def get(self, key: str) -> Optional[str]:
        item = self.index.get(key)
        if item:
            path = item.get("path")
            if path and os.path.exists(path):
                item["last_accessed"] = time.time()
                return path
            else:
                del self.index[key]
        return None

    def put(self, key: str, source_path: str) -> str:
        safe_key = "".join(c if c.isalnum() or c in ("-", "_", ".") else "_" for c in key)
        dest_filename = f"{safe_key}_{os.path.basename(source_path)}"
        dest_path = os.path.join(self.cache_dir, dest_filename)

        if source_path != dest_path:
            shutil.copy2(source_path, dest_path)

        file_size = os.path.getsize(dest_path)
        self.index[key] = {
            "path": dest_path,
            "size": file_size,
            "last_accessed": time.time(),
        }
        self._evict_if_needed()
        self._save_index()
        return dest_path

    def _evict_if_needed(self):
        total_size = sum(item.get("size", 0) for item in self.index.values())
        if total_size <= self.max_bytes:
            return

        # Sort entries by last_accessed ascending (oldest first)
        sorted_keys = sorted(self.index.keys(), key=lambda k: self.index[k].get("last_accessed", 0))

        for k in sorted_keys:
            if total_size <= self.max_bytes:
                break
            item = self.index.pop(k, None)
            if item:
                p = item.get("path")
                s = item.get("size", 0)
                if p and os.path.exists(p):
                    try:
                        os.remove(p)
                        total_size -= s
                    except OSError:
                        pass


disk_cache = DiskLruCache()

