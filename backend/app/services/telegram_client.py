import asyncio
import logging
from typing import AsyncGenerator, Dict, Optional, Tuple
from fastapi import HTTPException
from telethon import TelegramClient
from telethon.errors import FloodWaitError, SessionPasswordNeededError
from telethon.sessions import StringSession
from telethon.tl.functions.channels import CreateChannelRequest
from telethon.tl.types import InputPeerChannel, PeerChannel
from app.config import get_settings
from app.models.user import User
from app.services.crypto import decrypt_session

logger = logging.getLogger(__name__)
settings = get_settings()

# In-memory pool for active user clients (post-login)
_active_clients: Dict[int, TelegramClient] = {}

# In-memory pool for pending login sessions (during send-code -> verify-code -> 2fa)
_pending_logins: Dict[str, dict] = {}

# In-memory pool for pending QR login sessions
_pending_qr_logins: Dict[str, dict] = {}


def _clean_phone(phone: str) -> str:
    return phone.strip().replace(" ", "").replace("-", "")


def check_api_credentials():
    if not settings.TELEGRAM_API_ID or not settings.TELEGRAM_API_HASH or settings.TELEGRAM_API_ID == 0:
        raise HTTPException(
            status_code=500,
            detail="TELEGRAM_API_ID and TELEGRAM_API_HASH must be configured in .env (get them from https://my.telegram.org)"
        )


async def run_with_floodwait(coro_fn, max_retries: int = 3):
    """Executes a Telegram coroutine function with automatic FloodWait retry."""
    for attempt in range(max_retries):
        try:
            return await coro_fn()
        except FloodWaitError as e:
            logger.warning(f"Telegram FloodWaitError: waiting {e.seconds}s (attempt {attempt + 1}/{max_retries})")
            if e.seconds > 60:
                raise HTTPException(
                    status_code=429,
                    detail=f"Telegram flood limit reached. Please wait {e.seconds} seconds before trying again."
                )
            await asyncio.sleep(e.seconds)
        except Exception as e:
            if isinstance(e, HTTPException):
                raise e
            logger.error(f"Telegram operation failed: {e}")
            raise HTTPException(status_code=500, detail=f"Telegram error: {str(e)}")
    raise HTTPException(status_code=429, detail="Telegram request timed out after multiple retries due to rate limits.")


async def send_login_code(phone: str) -> str:
    """
    Sends OTP code to the phone number and retains active Telegram client in memory
    so the MTProto session and DC connection are preserved for verify_code.
    Returns phone_code_hash.
    """
    check_api_credentials()
    clean_p = _clean_phone(phone)

    # Disconnect previous pending login if any
    if clean_p in _pending_logins:
        old = _pending_logins.pop(clean_p)
        try:
            if old["client"].is_connected():
                await old["client"].disconnect()
        except Exception:
            pass

    client = TelegramClient(StringSession(), settings.TELEGRAM_API_ID, settings.TELEGRAM_API_HASH)
    await client.connect()

    async def _send():
        return await client.send_code_request(clean_p)

    try:
        sent_code = await run_with_floodwait(_send)
        _pending_logins[clean_p] = {
            "client": client,
            "phone_code_hash": sent_code.phone_code_hash
        }
        return sent_code.phone_code_hash
    except Exception as e:
        try:
            await client.disconnect()
        except Exception:
            pass
        raise e


async def verify_login_code(
    phone: str,
    code: str,
    phone_code_hash: Optional[str] = None
) -> Tuple[bool, Optional[TelegramClient], Optional[str], Optional[dict]]:
    """
    Verifies OTP code on the active connected client.
    Returns: (needs_2fa, client, session_str, user_dict)
    """
    check_api_credentials()
    clean_p = _clean_phone(phone)

    if clean_p not in _pending_logins:
        raise HTTPException(
            status_code=400,
            detail="No pending login session found for this phone. Please request a new code using /auth/send-code."
        )

    pending = _pending_logins[clean_p]
    client: TelegramClient = pending["client"]
    active_hash = phone_code_hash or pending["phone_code_hash"]

    if not client.is_connected():
        await client.connect()

    try:
        try:
            user = await client.sign_in(phone=clean_p, code=code.strip(), phone_code_hash=active_hash)
            session_str = client.session.save()
            me = await client.get_me()
            # Remove from pending logins
            _pending_logins.pop(clean_p, None)
            return False, client, session_str, {
                "id": me.id,
                "phone": me.phone,
                "first_name": me.first_name,
                "username": me.username,
                "is_premium": getattr(me, "premium", False) or False
            }
        except SessionPasswordNeededError:
            # 2FA password is required; keep client active in _pending_logins
            return True, client, None, None
    except Exception as e:
        if isinstance(e, HTTPException):
            raise e
        logger.error(f"Verify code failed: {e}")
        raise HTTPException(status_code=400, detail=f"Verification failed: {str(e)}")


async def verify_login_2fa(
    password: str,
    phone: Optional[str] = None,
    qr_id: Optional[str] = None
) -> Tuple[TelegramClient, str, dict]:
    """
    Verifies 2FA password on the active client (phone or QR session) and completes login.
    Returns: (client, session_str, user_dict)
    """
    check_api_credentials()
    client: Optional[TelegramClient] = None

    if phone:
        clean_p = _clean_phone(phone)
        if clean_p not in _pending_logins:
            raise HTTPException(
                status_code=400,
                detail="No pending 2FA login session found. Please start login again from /auth/send-code."
            )
        client = _pending_logins[clean_p]["client"]
    elif qr_id:
        if qr_id not in _pending_qr_logins:
            raise HTTPException(
                status_code=400,
                detail="No pending QR login session found. Please generate a new QR code."
            )
        client = _pending_qr_logins[qr_id]["client"]
    else:
        raise HTTPException(status_code=400, detail="Either phone or qr_id is required for 2FA.")

    if not client.is_connected():
        await client.connect()

    try:
        await client.sign_in(password=password)
        session_str = client.session.save()
        me = await client.get_me()
        if phone:
            _pending_logins.pop(_clean_phone(phone), None)
        if qr_id:
            _pending_qr_logins.pop(qr_id, None)
        return client, session_str, {
            "id": me.id,
            "phone": me.phone,
            "first_name": me.first_name,
            "username": me.username,
            "is_premium": getattr(me, "premium", False) or False
        }
    except Exception as e:
        if isinstance(e, HTTPException):
            raise e
        logger.error(f"2FA verification failed: {e}")
        raise HTTPException(status_code=400, detail=f"2FA password verification failed: {str(e)}")


async def start_qr_login() -> dict:
    """Starts a Telegram QR code login session."""
    import uuid
    check_api_credentials()
    client = TelegramClient(StringSession(), settings.TELEGRAM_API_ID, settings.TELEGRAM_API_HASH)
    await client.connect()
    try:
        qr = await client.qr_login()
        qr_id = str(uuid.uuid4())
        _pending_qr_logins[qr_id] = {
            "client": client,
            "qr": qr
        }
        return {
            "qr_id": qr_id,
            "token_url": qr.url,
            "expires_at": qr.expires.isoformat() if getattr(qr, "expires", None) else None
        }
    except Exception as e:
        try:
            await client.disconnect()
        except Exception:
            pass
        logger.error(f"Failed to start QR login: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to start QR login: {str(e)}")


async def check_qr_login_status(
    qr_id: str
) -> Tuple[bool, bool, Optional[TelegramClient], Optional[str], Optional[dict]]:
    """
    Checks if user scanned the QR code.
    Returns: (is_done, needs_2fa, client, session_str, user_dict)
    """
    if qr_id not in _pending_qr_logins:
        raise HTTPException(status_code=404, detail="QR session not found or expired.")

    item = _pending_qr_logins[qr_id]
    client: TelegramClient = item["client"]
    qr = item["qr"]

    try:
        try:
            # Poll wait with short timeout
            user = await asyncio.wait_for(qr.wait(), timeout=0.6)
            session_str = client.session.save()
            me = await client.get_me()
            _pending_qr_logins.pop(qr_id, None)
            return True, False, client, session_str, {
                "id": me.id,
                "phone": me.phone,
                "first_name": me.first_name,
                "username": me.username,
                "is_premium": getattr(me, "premium", False) or False
            }
        except asyncio.TimeoutError:
            # Still waiting for scan
            return False, False, None, None, None
        except SessionPasswordNeededError:
            return True, True, client, None, None
    except Exception as e:
        logger.error(f"Error checking QR login: {e}")
        raise HTTPException(status_code=400, detail=f"QR verification failed: {str(e)}")


async def get_or_create_storage_channel(client: TelegramClient) -> Tuple[int, int]:
    """
    Finds existing channel by name (e.g. 'prakash' or 'TeleVault Storage'),
    or creates a new one, or falls back to an existing channel / Saved Messages.
    Returns (channel_id, access_hash).
    """
    target_name = (settings.STORAGE_CHANNEL_NAME or "").strip().lower()
    candidate_channel = None

    async def _check_and_create():
        nonlocal candidate_channel
        # 1. Search existing dialogs
        async for dialog in client.iter_dialogs():
            d_name = (dialog.name or "").strip().lower()
            if dialog.is_channel or dialog.is_group:
                # Match target_name or 'prakash'
                if target_name and (d_name == target_name or target_name in d_name or "prakash" in d_name):
                    logger.info(f"Matched existing storage channel: {dialog.name} (id={dialog.entity.id})")
                    return dialog.entity.id, getattr(dialog.entity, "access_hash", 0)
                
                # Keep any existing channel as backup candidate
                if candidate_channel is None and dialog.is_channel:
                    candidate_channel = dialog

        # 2. Try creating a new channel if no match was found
        try:
            title_to_create = settings.STORAGE_CHANNEL_NAME or "TeleVault Storage"
            created = await client(CreateChannelRequest(
                title=title_to_create,
                about="TeleVault personal cloud storage channel. Files stored here in original quality.",
                megagroup=False
            ))
            channel = created.chats[0]
            return channel.id, getattr(channel, "access_hash", 0)
        except Exception as create_err:
            logger.warning(f"CreateChannelRequest failed ({create_err}). Falling back to existing channel/chat.")
            
            # 3. Fallback: If creation is blocked (e.g. spamreported), use any existing channel
            if candidate_channel is not None:
                logger.info(f"Using fallback channel: {candidate_channel.name} (id={candidate_channel.entity.id})")
                return candidate_channel.entity.id, getattr(candidate_channel.entity, "access_hash", 0)

            # 4. Ultimate fallback: Use Saved Messages
            me = await client.get_me()
            logger.info(f"Using 'Saved Messages' as storage backend (id={me.id})")
            return me.id, getattr(me, "access_hash", 0)

    return await run_with_floodwait(_check_and_create)


async def get_user_client(user: User) -> TelegramClient:
    """Retrieves or connects a Telethon client for an authenticated User."""
    check_api_credentials()
    user_id = user.id

    if user_id in _active_clients:
        client = _active_clients[user_id]
        if client.is_connected():
            return client
        try:
            await client.connect()
            if await client.is_user_authorized():
                return client
        except Exception as e:
            logger.warning(f"Reconnecting active client for user {user_id} failed: {e}")

    # Decrypt stored session
    session_str = decrypt_session(user.session_encrypted)
    client = TelegramClient(StringSession(session_str), settings.TELEGRAM_API_ID, settings.TELEGRAM_API_HASH)
    await client.connect()

    if not await client.is_user_authorized():
        raise HTTPException(status_code=401, detail="Telegram session expired or unauthorized. Please log in again.")

    _active_clients[user_id] = client
    return client


async def get_channel_entity(client: TelegramClient, user: User):
    """Resolves storage entity for the user."""
    if not user.storage_channel_id:
        raise HTTPException(status_code=400, detail="User has no storage channel assigned.")

    try:
        if user.storage_channel_access_hash:
            return InputPeerChannel(user.storage_channel_id, user.storage_channel_access_hash)
    except Exception:
        pass

    try:
        return await client.get_entity(user.storage_channel_id)
    except Exception:
        return PeerChannel(user.storage_channel_id)


async def upload_file_as_document(
    client: TelegramClient,
    channel_peer,
    file_path: str,
    file_name: str,
    mime_type: Optional[str] = None,
    progress_callback = None
) -> int:
    """
    Uploads a file to Telegram with force_document=True to guarantee no compression.
    Returns the telegram message ID.
    """
    async def _upload():
        try:
            msg = await client.send_file(
                entity=channel_peer,
                file=file_path,
                force_document=True,
                caption=file_name,
                progress_callback=progress_callback
            )
            return msg.id
        except Exception as e:
            logger.warning(f"send_file with peer failed ({e}), attempting to resolve entity...")
            resolved = await client.get_entity(channel_peer)
            msg = await client.send_file(
                entity=resolved,
                file=file_path,
                force_document=True,
                caption=file_name,
                progress_callback=progress_callback
            )
            return msg.id

    return await run_with_floodwait(_upload)


async def stream_telegram_file(
    client: TelegramClient,
    channel_peer,
    message_id: int,
    offset: int = 0,
    limit: Optional[int] = None,
    chunk_size: int = 512 * 1024
) -> AsyncGenerator[bytes, None]:
    """Streams a Telegram file message chunk by chunk, with support for offset and limit (Range streaming)."""
    msg = await client.get_messages(channel_peer, ids=message_id)
    if not msg or not msg.media:
        raise HTTPException(status_code=404, detail="File media not found in Telegram storage channel.")

    async for chunk in client.iter_download(msg.media, offset=offset, limit=limit, chunk_size=chunk_size):
        yield chunk


async def disconnect_all_clients():
    """Gracefully disconnects all active and pending clients."""
    for user_id, client in list(_active_clients.items()):
        try:
            if client.is_connected():
                await client.disconnect()
        except Exception:
            pass
    _active_clients.clear()

    for p, item in list(_pending_logins.items()):
        try:
            if item["client"].is_connected():
                await item["client"].disconnect()
        except Exception:
            pass
    _pending_logins.clear()
