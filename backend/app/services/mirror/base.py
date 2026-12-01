"""
Base MirrorTarget Interface.

Defines the contract for all redundant backup targets:
- LocalFolderTarget
- S3CompatibleTarget
- TelegramChannelTarget
"""

from abc import ABC, abstractmethod
from typing import Any, AsyncIterator, Dict, List, Optional


class MirrorTarget(ABC):
    """
    Abstract interface for a secondary mirror storage destination.
    """

    def __init__(self, target_id: str, config: Dict[str, Any]):
        self.target_id = target_id
        self.config = config

    @abstractmethod
    async def test_connection(self) -> Dict[str, Any]:
        """
        Tests reachability, credentials, write permissions, and available storage.
        Returns:
            dict with {"ok": bool, "message": str, "free_space_bytes": Optional[int], ...}
        """
        pass

    @abstractmethod
    async def put(
        self,
        object_key: str,
        stream: AsyncIterator[bytes],
        size: int,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Uploads or writes a byte stream into the mirror target at `object_key`.
        Returns:
            dict with {"object_key": str, "size": int, "sha256": str, ...}
        """
        pass

    @abstractmethod
    async def get(self, object_key: str) -> AsyncIterator[bytes]:
        """
        Reads and yields chunks of the object stored at `object_key`.
        """
        pass

    @abstractmethod
    async def exists(
        self,
        object_key: str,
        size: Optional[int] = None,
        sha256: Optional[str] = None,
    ) -> bool:
        """
        Checks whether `object_key` exists on the target, optionally verifying
        its byte length and/or SHA-256 hash.
        """
        pass

    @abstractmethod
    async def delete(self, object_key: str) -> bool:
        """
        Deletes `object_key` from the target. Returns True if deleted or did not exist.
        """
        pass

    @abstractmethod
    async def list(self, prefix: str = "") -> List[Dict[str, Any]]:
        """
        Lists stored objects under `prefix`.
        Each item is a dict with {"object_key": str, "size": int, "last_modified": Optional[datetime]}.
        """
        pass

    @property
    @abstractmethod
    def capabilities(self) -> Dict[str, Any]:
        """
        Returns capabilities of this target:
        {
            "supports_encryption": bool,
            "supports_direct_forward": bool,
            "supports_free_space_check": bool,
            "is_independent_account": bool,
        }
        """
        pass
