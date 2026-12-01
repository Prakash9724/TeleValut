"""
Mirror Target Package.
"""

from app.services.mirror.base import MirrorTarget
from app.services.mirror.encryption import (
    decrypt_stream,
    derive_key,
    encrypt_stream,
    generate_encryption_metadata,
    verify_encryption_metadata,
)
from app.services.mirror.local import LocalFolderTarget
from app.services.mirror.s3 import S3CompatibleTarget
from app.services.mirror.telegram import TelegramChannelTarget

__all__ = [
    "MirrorTarget",
    "LocalFolderTarget",
    "S3CompatibleTarget",
    "TelegramChannelTarget",
    "encrypt_stream",
    "decrypt_stream",
    "derive_key",
    "generate_encryption_metadata",
    "verify_encryption_metadata",
]
