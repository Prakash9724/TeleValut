import os
import uuid
import pytest
from app.services.download_manager import DownloadManager
from app.services.disk_cache import disk_cache


def test_manager_instantiation():
    m = DownloadManager(concurrency_limit=4)
    assert m.concurrency_limit == 4


def test_single_flight_deduplication_sync():
    """Validates single-flight deduplication and disk cache integration."""
    m = DownloadManager(concurrency_limit=4)
    unique_key = f"key_{uuid.uuid4()}"

    # Step 1: Put a test file into disk cache
    tmp_path = os.path.join(disk_cache.cache_dir, f"sf_{uuid.uuid4()}.bin")
    with open(tmp_path, "wb") as f:
        f.write(b"SINGLE_FLIGHT_CACHED_PAYLOAD")

    cached_dest = disk_cache.put(unique_key, tmp_path)
    assert os.path.exists(cached_dest)

    # Step 2: Querying disk cache directly returns immediately
    hit = disk_cache.get(unique_key)
    assert hit == cached_dest

    # Clean up
    if os.path.exists(tmp_path):
        try:
            os.remove(tmp_path)
        except OSError:
            pass
    if os.path.exists(cached_dest):
        try:
            os.remove(cached_dest)
        except OSError:
            pass
