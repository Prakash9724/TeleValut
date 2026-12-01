"""
Local Folder Mirror Target.

Stores redundant copies on an external hard drive, USB, or local NAS mount.
Guarantees:
- Free space checks
- Atomic writes via temp files + fsync + os.replace
- Full directory creation and prefix listing
"""

import asyncio
import hashlib
import os
import shutil
import uuid
from datetime import datetime, timezone
from typing import Any, AsyncIterator, Dict, List, Optional
from app.services.mirror.base import MirrorTarget


class LocalFolderTarget(MirrorTarget):
    def __init__(self, target_id: str, config: Dict[str, Any]):
        super().__init__(target_id, config)
        self.base_path = os.path.abspath(config.get("path", ""))

    def _get_full_path(self, object_key: str) -> str:
        # Normalize key and prevent directory traversal
        clean_key = object_key.replace("/", os.sep).lstrip(os.sep)
        full_path = os.path.abspath(os.path.join(self.base_path, clean_key))
        if not full_path.startswith(self.base_path):
            raise ValueError(f"Invalid object key attempting path traversal: {object_key}")
        return full_path

    async def test_connection(self) -> Dict[str, Any]:
        """Validates path existence, directory write permissions, and disk space."""
        def _sync_test():
            if not os.path.exists(self.base_path):
                try:
                    os.makedirs(self.base_path, exist_ok=True)
                except Exception as e:
                    return {
                        "ok": False,
                        "message": f"Base path does not exist and could not be created: {str(e)}",
                    }

            # Test write permissions via temp probe file
            probe_path = os.path.join(self.base_path, f".televault_probe_{uuid.uuid4().hex}.tmp")
            try:
                with open(probe_path, "wb") as f:
                    f.write(b"probe")
                    f.flush()
                    os.fsync(f.fileno())
                os.remove(probe_path)
            except Exception as e:
                return {
                    "ok": False,
                    "message": f"Target path is not writable: {str(e)}",
                }

            # Check disk usage
            usage = shutil.disk_usage(self.base_path)
            return {
                "ok": True,
                "message": "Local folder is accessible and writable.",
                "free_space_bytes": usage.free,
                "total_space_bytes": usage.total,
                "used_space_bytes": usage.used,
                "path": self.base_path,
            }

        return await asyncio.to_thread(_sync_test)

    async def put(
        self,
        object_key: str,
        stream: AsyncIterator[bytes],
        size: int,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Streams bytes into a temporary file, hashes incrementally, fsyncs,
        and renames atomically to final destination.
        """
        dest_path = self._get_full_path(object_key)
        dest_dir = os.path.dirname(dest_path)
        os.makedirs(dest_dir, exist_ok=True)

        temp_path = dest_path + f".tmp.{uuid.uuid4().hex}"
        hasher = hashlib.sha256()
        bytes_written = 0

        try:
            with open(temp_path, "wb") as f:
                async for chunk in stream:
                    f.write(chunk)
                    hasher.update(chunk)
                    bytes_written += len(chunk)

                f.flush()
                os.fsync(f.fileno())

            # Atomic rename
            os.replace(temp_path, dest_path)
        except Exception as e:
            if os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except Exception:
                    pass
            raise IOError(f"Failed to write mirror object {object_key}: {str(e)}") from e

        return {
            "object_key": object_key,
            "size": bytes_written,
            "sha256": hasher.hexdigest(),
        }

    async def get(self, object_key: str) -> AsyncIterator[bytes]:
        """Yields chunks of the file stored at object_key."""
        dest_path = self._get_full_path(object_key)
        if not os.path.exists(dest_path):
            raise FileNotFoundError(f"Mirror object not found: {object_key}")

        chunk_size = 256 * 1024

        def _read_chunks():
            with open(dest_path, "rb") as f:
                while True:
                    data = f.read(chunk_size)
                    if not data:
                        break
                    yield data

        for chunk in await asyncio.to_thread(lambda: list(_read_chunks())):
            yield chunk

    async def exists(
        self,
        object_key: str,
        size: Optional[int] = None,
        sha256: Optional[str] = None,
    ) -> bool:
        dest_path = self._get_full_path(object_key)
        if not os.path.exists(dest_path):
            return False

        if size is not None:
            actual_size = os.path.getsize(dest_path)
            if actual_size != size:
                return False

        if sha256 is not None:
            def _calc_hash():
                h = hashlib.sha256()
                with open(dest_path, "rb") as f:
                    while True:
                        b = f.read(256 * 1024)
                        if not b:
                            break
                        h.update(b)
                return h.hexdigest()

            actual_hash = await asyncio.to_thread(_calc_hash)
            if actual_hash.lower() != sha256.lower():
                return False

        return True

    async def delete(self, object_key: str) -> bool:
        dest_path = self._get_full_path(object_key)
        if os.path.exists(dest_path):
            try:
                os.remove(dest_path)
            except Exception:
                return False
        return True

    async def list(self, prefix: str = "") -> List[Dict[str, Any]]:
        clean_prefix = prefix.replace("/", os.sep).lstrip(os.sep)
        search_root = os.path.join(self.base_path, clean_prefix) if clean_prefix else self.base_path
        results = []

        def _sync_list():
            if not os.path.exists(search_root):
                return []
            items = []
            for root, _, files in os.walk(search_root):
                for fname in files:
                    full = os.path.join(root, fname)
                    rel = os.path.relpath(full, self.base_path).replace(os.sep, "/")
                    try:
                        stat = os.stat(full)
                        items.append({
                            "object_key": rel,
                            "size": stat.st_size,
                            "last_modified": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc),
                        })
                    except Exception:
                        pass
            return items

        return await asyncio.to_thread(_sync_list)

    @property
    def capabilities(self) -> Dict[str, Any]:
        return {
            "supports_encryption": True,
            "supports_direct_forward": False,
            "supports_free_space_check": True,
            "is_independent_account": True,
        }
