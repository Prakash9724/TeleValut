"""
Telegram Channel Mirror Target.

Two operational modes:
Mode (a) 'same_account':
  Fast server-side message forwarding / media copy via existing user Telethon client.
  NOTE: Does NOT protect against loss of the Telegram account itself!

Mode (b) 'another_account':
  Independent second Telegram account with its own encrypted Telethon session string.
  Protects against primary account ban, loss, or compromise.
"""

import asyncio
import hashlib
import logging
import os
import tempfile
import uuid
from typing import Any, AsyncIterator, Dict, List, Optional
from telethon import TelegramClient
from telethon.sessions import StringSession
from app.config import get_settings
from app.services.crypto import decrypt_session
from app.services.mirror.base import MirrorTarget
from app.services.telegram_client import resolve_channel_peer, run_with_floodwait

logger = logging.getLogger("televault.mirror.telegram")
settings = get_settings()


class TelegramChannelTarget(MirrorTarget):
    def __init__(self, target_id: str, config: Dict[str, Any], user_client: Optional[TelegramClient] = None):
        super().__init__(target_id, config)
        self.channel_id = int(config.get("channel_id", 0))
        self.access_hash = config.get("access_hash")
        if self.access_hash is not None:
            self.access_hash = int(self.access_hash)
        self.mode = config.get("mode", "same_account")  # "same_account" or "another_account"
        self.secondary_session_encrypted = config.get("secondary_session_encrypted")
        self._user_client = user_client
        self._secondary_client: Optional[TelegramClient] = None
        # In-memory mapping of object_key -> telegram_message_id
        self._key_to_msg_id: Dict[str, int] = config.get("msg_id_map", {})

    async def _get_client(self) -> TelegramClient:
        if self.mode == "same_account":
            if self._user_client:
                return self._user_client
            raise ValueError("Primary user Telegram client must be provided for mode 'same_account'.")

        # Mode: another_account
        if self._secondary_client is None:
            if not self.secondary_session_encrypted:
                raise ValueError("secondary_session_encrypted is required for mode 'another_account'.")
            session_str = decrypt_session(self.secondary_session_encrypted)
            client = TelegramClient(
                StringSession(session_str),
                settings.TELEGRAM_API_ID,
                settings.TELEGRAM_API_HASH,
            )
            await client.connect()
            if not await client.is_user_authorized():
                raise PermissionError("Secondary Telegram session is not authorized or expired.")
            self._secondary_client = client

        return self._secondary_client

    async def _get_channel_peer(self, client: TelegramClient):
        return await resolve_channel_peer(client, self.channel_id, self.access_hash)

    async def test_connection(self) -> Dict[str, Any]:
        """Verifies channel resolution and send permissions on the target channel."""
        try:
            client = await self._get_client()
            peer = await self._get_channel_peer(client)
            entity = await client.get_entity(peer)

            # Check send permissions with a test message
            test_msg = await run_with_floodwait(
                lambda: client.send_message(peer, f"TeleVault Mirror Connection Test [Target {self.target_id[:8]}]")
            )
            await run_with_floodwait(lambda: client.delete_messages(peer, [test_msg.id]))

            title = getattr(entity, "title", str(self.channel_id))
            return {
                "ok": True,
                "message": f"Successfully connected to Telegram channel '{title}'.",
                "channel_id": self.channel_id,
                "title": title,
                "mode": self.mode,
                "warning": (
                    "Warning: 'same_account' mode does not protect against loss of your primary Telegram account."
                    if self.mode == "same_account"
                    else None
                ),
            }
        except Exception as e:
            return {
                "ok": False,
                "message": f"Telegram channel connection failed: {str(e)}",
            }

    async def put(
        self,
        object_key: str,
        stream: AsyncIterator[bytes],
        size: int,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Uploads or forwards object to the mirror channel.
        """
        client = await self._get_client()
        peer = await self._get_channel_peer(client)
        meta = metadata or {}
        caption = meta.get("caption") or f"TeleVault Mirror {object_key}"

        # Fast server-side forwarding for mode (a) if source message info is available
        source_msg_id = meta.get("source_msg_id")
        source_peer = meta.get("source_peer")

        if self.mode == "same_account" and source_msg_id and source_peer:
            try:
                # Direct forward / copy
                forwarded = await run_with_floodwait(
                    lambda: client.forward_messages(peer, [source_msg_id], from_peer=source_peer)
                )
                msg = forwarded[0] if isinstance(forwarded, list) else forwarded
                self._key_to_msg_id[object_key] = msg.id
                return {
                    "object_key": object_key,
                    "size": size,
                    "sha256": meta.get("part_sha256", ""),
                    "telegram_message_id": msg.id,
                }
            except Exception as e:
                logger.warning(f"Direct forward failed ({e}), falling back to stream upload...")

        # Stream upload via temporary file buffer
        temp_dir = tempfile.gettempdir()
        temp_path = os.path.join(temp_dir, f"tv_mirror_up_{uuid.uuid4().hex}.tmp")
        hasher = hashlib.sha256()
        bytes_written = 0

        try:
            with open(temp_path, "wb") as f:
                async for chunk in stream:
                    f.write(chunk)
                    hasher.update(chunk)
                    bytes_written += len(chunk)

            filename = meta.get("filename") or os.path.basename(object_key)
            msg = await run_with_floodwait(
                lambda: client.send_file(
                    entity=peer,
                    file=temp_path,
                    force_document=True,
                    caption=caption,
                )
            )
            self._key_to_msg_id[object_key] = msg.id
            return {
                "object_key": object_key,
                "size": bytes_written,
                "sha256": hasher.hexdigest(),
                "telegram_message_id": msg.id,
            }
        finally:
            if os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except Exception:
                    pass

    async def get(self, object_key: str) -> AsyncIterator[bytes]:
        """Streams media back from Telegram channel message."""
        msg_id = self._key_to_msg_id.get(object_key)
        if not msg_id:
            raise FileNotFoundError(f"No Telegram message recorded for mirror key {object_key}")

        client = await self._get_client()
        peer = await self._get_channel_peer(client)
        msg = await run_with_floodwait(lambda: client.get_messages(peer, ids=msg_id))
        if not msg or not msg.media:
            raise FileNotFoundError(f"Telegram message {msg_id} not found or has no media.")

        async for chunk in client.iter_download(msg.media, chunk_size=256 * 1024):
            yield chunk

    async def exists(
        self,
        object_key: str,
        size: Optional[int] = None,
        sha256: Optional[str] = None,
    ) -> bool:
        msg_id = self._key_to_msg_id.get(object_key)
        if not msg_id:
            return False

        try:
            client = await self._get_client()
            peer = await self._get_channel_peer(client)
            msg = await run_with_floodwait(lambda: client.get_messages(peer, ids=msg_id))
            if not msg or not msg.media:
                return False

            if size is not None:
                msg_size = getattr(getattr(msg, "file", None), "size", None)
                if msg_size is not None and msg_size != size:
                    return False

            return True
        except Exception:
            return False

    async def delete(self, object_key: str) -> bool:
        msg_id = self._key_to_msg_id.pop(object_key, None)
        if not msg_id:
            return True

        try:
            client = await self._get_client()
            peer = await self._get_channel_peer(client)
            await run_with_floodwait(lambda: client.delete_messages(peer, [msg_id]))
            return True
        except Exception:
            return False

    async def list(self, prefix: str = "") -> List[Dict[str, Any]]:
        return [{"object_key": k, "telegram_message_id": v} for k, v in self._key_to_msg_id.items() if k.startswith(prefix)]

    @property
    def capabilities(self) -> Dict[str, Any]:
        return {
            "supports_encryption": False,
            "supports_direct_forward": self.mode == "same_account",
            "supports_free_space_check": False,
            "is_independent_account": self.mode == "another_account",
        }
