import hashlib
import math
import os
from typing import AsyncGenerator, List, Tuple


# Default Telegram document size limits
DEFAULT_PART_SIZE = 1536 * 1024 * 1024  # 1.5 GB for standard accounts
PREMIUM_PART_SIZE = 3584 * 1024 * 1024  # 3.5 GB for premium accounts


def get_max_part_size(is_premium: bool = False) -> int:
    """Returns the maximum chunk part size in bytes."""
    return PREMIUM_PART_SIZE if is_premium else DEFAULT_PART_SIZE


def calculate_parts_count(total_size: int, is_premium: bool = False) -> int:
    """Calculates how many Telegram document parts a file requires."""
    max_part = get_max_part_size(is_premium)
    if total_size <= max_part:
        return 1
    return max(1, math.ceil(total_size / max_part))


def create_file_part(
    source_file_path: str,
    part_index: int,
    start_offset: int,
    length: int,
    output_part_path: str
) -> Tuple[int, str]:
    """
    Carves out a single part from a large file, saving to output_part_path.
    Returns (actual_bytes_written, part_sha256).
    """
    hasher = hashlib.sha256()
    bytes_written = 0
    buffer_size = 4 * 1024 * 1024  # 4 MB read buffer

    with open(source_file_path, "rb") as src, open(output_part_path, "wb") as dst:
        src.seek(start_offset)
        remaining = length
        while remaining > 0:
            to_read = min(buffer_size, remaining)
            chunk = src.read(to_read)
            if not chunk:
                break
            dst.write(chunk)
            hasher.update(chunk)
            bytes_written += len(chunk)
            remaining -= len(chunk)

    return bytes_written, hasher.hexdigest()

