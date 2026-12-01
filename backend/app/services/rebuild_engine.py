"""
Rebuild Engine for TeleVault Tier 1 self-healing index.

Reconstructs the complete library (files, parts, folders, names, dates, trash status)
from the Telegram channel alone using Checkpoint + Log Replay:
1. Verify pinned vault marker
2. Load newest valid checkpoint televault-index-<n>.json.gz
3. Replay TV1 / TV1E captions forward from high_water_message_id
4. Reconstruct folder hierarchy and assemble multi-part files
5. Support dry-run, temporary SQLite DB for drills, and passphrase for encrypted captions
"""

import asyncio
from datetime import datetime, timezone
import gzip
import io
import json
import logging
import os
import uuid
from typing import Any, Callable, Coroutine, Dict, List, Optional, Set, Tuple
from telethon import TelegramClient
from telethon.tl.types import MessageMediaDocument
from app.services.caption_metadata import parse_caption
from app.models.file import File as FileModel
from app.models.file_part import FilePart as FilePartModel
from app.models.folder import Folder as FolderModel

logger = logging.getLogger("televault.rebuild_engine")


class RebuildEngine:
    """
    Self-healing index rebuilder that replays checkpoints and caption logs.
    """

    def __init__(self, client: TelegramClient, channel_peer, passphrase: Optional[str] = None):
        self.client = client
        self.channel_peer = channel_peer
        self.passphrase = passphrase

    async def scan_channel(
        self,
        user_id: int,
        progress_cb: Optional[Callable[[int, int, str], Coroutine[Any, Any, None]]] = None,
    ) -> Dict[str, Any]:
        """
        Scans channel to find pinned marker, checkpoints, and log operations.
        Returns state ready for commit or diff comparison.
        """
        if progress_cb:
            await progress_cb(0, 100, "Scanning channel for vault marker...")

        # 1. Pinned vault marker
        vault_id = None
        pinned_msg_id = None

        try:
            chat = await self.client.get_entity(self.channel_peer)
            async for msg in self.client.iter_messages(chat, limit=30):
                if msg.text and "TeleVault vault " in msg.text and "schema 1" in msg.text:
                    parts = msg.text.strip().split()
                    for idx, p in enumerate(parts):
                        if p == "vault" and idx + 1 < len(parts):
                            vault_id = parts[idx + 1]
                            pinned_msg_id = msg.id
                            break
                    if vault_id:
                        break
        except Exception as e:
            logger.warning(f"Error checking vault marker: {e}")

        logger.info(f"Rebuilder found vault_id={vault_id}, marker_msg={pinned_msg_id}")

        # 2. Find and load latest valid checkpoint
        if progress_cb:
            await progress_cb(10, 100, "Locating latest valid checkpoint...")

        checkpoint_data: Optional[Dict[str, Any]] = None
        high_water_msg_id = 0

        # Scan for checkpoint documents
        checkpoint_candidates = []
        async for msg in self.client.iter_messages(self.channel_peer, limit=100):
            has_checkpoint_file = (
                msg.file
                and (msg.file.name or "").startswith("televault-index-")
                and (msg.file.name or "").endswith(".json.gz")
            )
            has_checkpoint_text = msg.text and msg.text.startswith("TeleVault checkpoint ")
            if has_checkpoint_file or has_checkpoint_text:
                checkpoint_candidates.append(msg)

        # Sort newest message first
        checkpoint_candidates.sort(key=lambda m: m.id, reverse=True)

        for chk_msg in checkpoint_candidates:
            try:
                # Download document bytes
                bio = io.BytesIO()
                await self.client.download_media(chk_msg, file=bio)
                bio.seek(0)
                raw_bytes = bio.read()

                # Decompress gzip
                decompressed = gzip.decompress(raw_bytes)
                parsed = json.loads(decompressed.decode("utf-8"))
                if parsed.get("schema_version") == 1 and "files" in parsed:
                    checkpoint_data = parsed
                    high_water_msg_id = int(parsed.get("high_water_message_id", 0))
                    logger.info(
                        f"Successfully loaded checkpoint from msg_id={chk_msg.id}, high_water={high_water_msg_id}"
                    )
                    break
            except Exception as exc:
                logger.warning(f"Checkpoint message {chk_msg.id} was corrupted or invalid ({exc}), trying previous...")

        # 3. Initialize state from checkpoint (if any)
        folders_map: Dict[str, Dict[str, Any]] = {}
        files_map: Dict[str, Dict[str, Any]] = {}
        parts_list: List[Dict[str, Any]] = []

        if checkpoint_data:
            for fo in checkpoint_data.get("folders", []):
                folders_map[fo["id"]] = fo
            for fi in checkpoint_data.get("files", []):
                files_map[fi["id"]] = fi
            for pt in checkpoint_data.get("parts", []):
                parts_list.append(pt)

        # 4. Replay log messages forward from high_water_msg_id to head
        if progress_cb:
            await progress_cb(30, 100, f"Replaying log messages forward from msg_id {high_water_msg_id}...")

        chk_created_at = None
        if checkpoint_data and checkpoint_data.get("created_at"):
            try:
                chk_created_at = datetime.fromisoformat(checkpoint_data["created_at"])
                if chk_created_at.tzinfo is None:
                    chk_created_at = chk_created_at.replace(tzinfo=timezone.utc)
            except Exception:
                chk_created_at = None

        # Checkpoint race safety: replay with an overlap window of the last 500 messages
        replay_start_msg_id = max(0, high_water_msg_id - 500) if high_water_msg_id > 0 else 0

        # Fetch messages to replay
        log_messages = []
        async for msg in self.client.iter_messages(self.channel_peer, limit=None):
            is_new = msg.id > replay_start_msg_id
            m_edit = getattr(msg, "edit_date", None)
            if m_edit and m_edit.tzinfo is None:
                m_edit = m_edit.replace(tzinfo=timezone.utc)
            is_edited = bool(chk_created_at and m_edit and m_edit >= chk_created_at)

            if not checkpoint_data or is_new or is_edited:
                log_messages.append(msg)

        # Sort chronologically for ordered replay
        def _msg_sort_key(m):
            t = getattr(m, "edit_date", None) or m.date
            ts = t.timestamp() if hasattr(t, "timestamp") else 0
            return (ts, m.id)

        log_messages.sort(key=_msg_sort_key)
        total_msgs = len(log_messages)
        replayed_count = 0
        unknown_messages = []

        for idx, msg in enumerate(log_messages):
            caption = msg.text or ""
            if not caption and hasattr(msg, "message"):
                caption = msg.message or ""

            # 4A. Folder event log (TV1F)
            if caption.startswith("TV1F "):
                replayed_count += 1
                try:
                    f_data = json.loads(caption[5:].strip())
                    op = f_data.get("op")
                    f_id = str(f_data.get("id"))
                    ts_val = f_data.get("ts", int(msg.date.timestamp()))
                    dt_iso = datetime.fromtimestamp(ts_val, tz=timezone.utc).isoformat()

                    if op == "create":
                        folders_map[f_id] = {
                            "id": f_id,
                            "name": f_data.get("name") or "Unnamed Folder",
                            "parent_id": f_data.get("parent_id"),
                            "created_at": dt_iso,
                            "updated_at": dt_iso,
                            "deleted_at": None,
                        }
                    elif op == "rename":
                        if f_id in folders_map:
                            folders_map[f_id]["name"] = f_data.get("name")
                            folders_map[f_id]["updated_at"] = dt_iso
                        else:
                            folders_map[f_id] = {
                                "id": f_id,
                                "name": f_data.get("name") or "Renamed Folder",
                                "parent_id": None,
                                "created_at": dt_iso,
                                "updated_at": dt_iso,
                                "deleted_at": None,
                            }
                    elif op == "move":
                        if f_id in folders_map:
                            folders_map[f_id]["parent_id"] = f_data.get("parent_id")
                            folders_map[f_id]["updated_at"] = dt_iso
                    elif op == "delete":
                        if f_id in folders_map:
                            folders_map[f_id]["deleted_at"] = dt_iso
                except Exception as e:
                    logger.warning(f"Failed to parse TV1F message {msg.id}: {e}")
                continue

            # 4B. Permanent file delete log (TV1X)
            if caption.startswith("TV1X "):
                replayed_count += 1
                try:
                    x_data = json.loads(caption[5:].strip())
                    hard_del_id = str(x_data.get("id"))
                    if hard_del_id in files_map:
                        files_map.pop(hard_del_id, None)
                        logger.info(f"Replayed TV1X: purged permanently deleted file {hard_del_id}")
                except Exception as e:
                    logger.warning(f"Failed to parse TV1X message {msg.id}: {e}")
                continue

            # 4C. File & Part metadata (TV1 / TV1E)
            parsed = None
            if caption:
                try:
                    parsed = parse_caption(caption, passphrase=self.passphrase)
                except ValueError as ve:
                    # Encrypted caption with missing or wrong passphrase
                    raise ValueError(f"Encrypted message {msg.id} requires valid passphrase: {ve}") from ve

            if parsed:
                replayed_count += 1
                fid = parsed["file_id"]
                file_name = parsed["file_name"]
                folder_id = parsed["folder_id"]
                deleted_at = None
                if parsed.get("deleted_at_ts") and parsed["deleted_at_ts"] > 0:
                    deleted_at = datetime.fromtimestamp(parsed["deleted_at_ts"], tz=timezone.utc).isoformat()

                created_at = None
                if parsed.get("created_at_ts") and parsed["created_at_ts"] > 0:
                    created_at = datetime.fromtimestamp(parsed["created_at_ts"], tz=timezone.utc).isoformat()
                else:
                    created_at = datetime.fromtimestamp(int(msg.date.timestamp()), tz=timezone.utc).isoformat()

                taken_at = None
                if parsed.get("taken_at_ts"):
                    taken_at = datetime.fromtimestamp(parsed["taken_at_ts"], tz=timezone.utc).isoformat()

                if parsed["total_parts"] > 1:
                    # Multi-part file slice
                    parts_list.append({
                        "id": str(uuid.uuid4()),
                        "file_id": fid,
                        "part_index": parsed["part_index"] - 1,
                        "tg_message_id": msg.id,
                        "part_size": parsed["part_size"],
                        "part_sha256": parsed["part_sha256"],
                    })

                # Update or insert file
                if fid in files_map:
                    # Log mutation (rename, move, trash, or restore)
                    f_entry = files_map[fid]
                    f_entry["name"] = file_name
                    f_entry["folder_id"] = folder_id
                    f_entry["deleted_at"] = deleted_at
                    f_entry["updated_at"] = datetime.now(timezone.utc).isoformat()
                else:
                    files_map[fid] = {
                        "id": fid,
                        "user_id": user_id,
                        "name": file_name,
                        "folder_id": folder_id,
                        "size": parsed["total_size"],
                        "mime_type": parsed["mime_type"],
                        "sha256": parsed["part_sha256"] if parsed["total_parts"] == 1 else None,
                        "tg_message_id": msg.id,
                        "created_at": created_at,
                        "taken_at": taken_at,
                        "deleted_at": deleted_at,
                        "total_parts": parsed["total_parts"],
                        "upload_group_id": parsed["upload_group_id"],
                    }
            elif msg.file:
                # Non-TeleVault file or photo
                unknown_messages.append(msg.id)

            if progress_cb and (idx + 1) % 50 == 0:
                pct = 30 + int(((idx + 1) / max(1, total_msgs)) * 50)
                await progress_cb(pct, 100, f"Replaying message {idx + 1} of {total_msgs}...")

        # 5. Multi-part files assembly and completeness check
        if progress_cb:
            await progress_cb(85, 100, "Checking multi-part files completeness...")

        file_parts_grouped: Dict[str, List[Dict[str, Any]]] = {}
        for p in parts_list:
            file_parts_grouped.setdefault(p["file_id"], []).append(p)

        for fid, f_entry in files_map.items():
            expected_parts = f_entry.get("total_parts", 1)
            if expected_parts > 1:
                cur_parts = file_parts_grouped.get(fid, [])
                present_indices = {cp["part_index"] for cp in cur_parts}
                missing_indices = [i for i in range(expected_parts) if i not in present_indices]
                if missing_indices:
                    f_entry["is_incomplete"] = True
                    f_entry["missing_parts"] = missing_indices
                    logger.warning(f"File {fid} is incomplete! Missing parts: {missing_indices}")
                else:
                    f_entry["is_incomplete"] = False

        # 6. Reconstruct folder hierarchy (and Recovered / <id> for unknown folders)
        if progress_cb:
            await progress_cb(90, 100, "Reconstructing folders...")

        for fid, f_entry in files_map.items():
            target_fol = f_entry.get("folder_id")
            if target_fol and target_fol not in folders_map:
                # Folder mentioned by ID but unknown in checkpoint or TV1F log
                fol_str = str(target_fol)
                folders_map[fol_str] = {
                    "id": fol_str,
                    "name": f"Recovered / {fol_str[:8]}",
                    "parent_id": None,
                    "created_at": datetime.now(timezone.utc).isoformat(),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "deleted_at": None,
                }

        # 7. Rebuild Verification: Verify Telegram messages still exist
        if progress_cb:
            await progress_cb(94, 100, "Verifying message existence on Telegram...")

        msg_ids_to_check = set()
        for f in files_map.values():
            if f.get("tg_message_id"):
                msg_ids_to_check.add(f["tg_message_id"])
        for p in parts_list:
            if p.get("tg_message_id"):
                msg_ids_to_check.add(p["tg_message_id"])

        missing_msg_ids = set()
        id_list = list(msg_ids_to_check)

        if hasattr(self.client, "get_messages"):
            for b_start in range(0, len(id_list), 100):
                batch_ids = id_list[b_start : b_start + 100]
                try:
                    res = await self.client.get_messages(self.channel_peer, ids=batch_ids)
                    if not isinstance(res, list):
                        res = [res]
                    found_map = {m.id: m for m in res if m is not None and getattr(m, "id", None)}
                    for bid in batch_ids:
                        m_obj = found_map.get(bid)
                        if m_obj is None or getattr(m_obj, "empty", False):
                            missing_msg_ids.add(bid)
                except Exception as exc:
                    logger.warning(f"Error during batched get_messages verification: {exc}")

        missing_files = []
        healthy_files = []
        for fid, f_entry in files_map.items():
            f_mid = f_entry.get("tg_message_id")
            # If main message or any required part message is missing
            is_file_missing = f_mid in missing_msg_ids
            if not is_file_missing and f_entry.get("total_parts", 1) > 1:
                cur_parts = file_parts_grouped.get(fid, [])
                for cp in cur_parts:
                    if cp.get("tg_message_id") in missing_msg_ids:
                        is_file_missing = True
                        break

            if is_file_missing:
                f_entry["is_missing"] = True
                f_entry["missing_reason"] = "telegram_message_deleted"
                missing_files.append(f_entry)
            else:
                f_entry["is_missing"] = False
                healthy_files.append(f_entry)

        if progress_cb:
            await progress_cb(100, 100, "Scan, verification, and log replay complete.")

        return {
            "vault_id": vault_id,
            "checkpoint_loaded": checkpoint_data is not None,
            "high_water_message_id": high_water_msg_id,
            "replayed_log_messages": replayed_count,
            "total_files": len(healthy_files),
            "healthy_files_count": len(healthy_files),
            "missing_files_count": len(missing_files),
            "missing_files": missing_files,
            "total_folders": len(folders_map),
            "total_parts": len(parts_list),
            "unknown_files_count": len(unknown_messages),
            "files": healthy_files,
            "folders": list(folders_map.values()),
            "parts": parts_list,
        }

    async def apply_to_database(self, scan_result: Dict[str, Any], db_session, user_id: int):
        """
        Commits reconstructed folders, files, and parts into the given SQLAlchemy session.
        Uses bulk-indexed in-memory lookups to eliminate premature autoflushes.
        """
        channel_id = (
            self.channel_peer
            if isinstance(self.channel_peer, int)
            else (getattr(self.channel_peer, "channel_id", None) or getattr(self.channel_peer, "id", None) or 0)
        )

        # 1. Folders
        existing_folders = {fo.id: fo for fo in db_session.query(FolderModel).all()}
        for fo in scan_result["folders"]:
            c_at = datetime.fromisoformat(fo["created_at"]) if fo.get("created_at") else datetime.now(timezone.utc)
            u_at = datetime.fromisoformat(fo["updated_at"]) if fo.get("updated_at") else datetime.now(timezone.utc)
            d_at = datetime.fromisoformat(fo["deleted_at"]) if fo.get("deleted_at") else None

            existing_fo = existing_folders.get(fo["id"])
            if existing_fo:
                existing_fo.name = fo["name"]
                existing_fo.parent_id = fo.get("parent_id")
                existing_fo.deleted_at = d_at
                existing_fo.updated_at = u_at
            else:
                new_fo = FolderModel(
                    id=fo["id"],
                    user_id=user_id,
                    name=fo["name"],
                    parent_id=fo.get("parent_id"),
                    created_at=c_at,
                    updated_at=u_at,
                    deleted_at=d_at,
                )
                db_session.add(new_fo)
                existing_folders[fo["id"]] = new_fo
        db_session.flush()

        # 2. Files
        existing_files = {fi.id: fi for fi in db_session.query(FileModel).all()}
        for fi in scan_result["files"]:
            c_at = datetime.fromisoformat(fi["created_at"]) if fi.get("created_at") else datetime.now(timezone.utc)
            d_at = datetime.fromisoformat(fi["deleted_at"]) if fi.get("deleted_at") else None
            t_at = datetime.fromisoformat(fi["taken_at"]) if fi.get("taken_at") else None

            existing_fi = existing_files.get(fi["id"])
            if existing_fi:
                existing_fi.name = fi["name"]
                existing_fi.folder_id = fi.get("folder_id")
                existing_fi.deleted_at = d_at
                existing_fi.updated_at = datetime.now(timezone.utc)
            else:
                new_fi = FileModel(
                    id=fi["id"],
                    user_id=user_id,
                    folder_id=fi.get("folder_id"),
                    name=fi["name"],
                    size=fi["size"],
                    mime_type=fi.get("mime_type", "application/octet-stream"),
                    sha256=fi.get("sha256"),
                    tg_message_id=fi.get("tg_message_id"),
                    tg_channel_id=channel_id,
                    created_at=c_at,
                    taken_at=t_at,
                    deleted_at=d_at,
                )
                db_session.add(new_fi)
                existing_files[fi["id"]] = new_fi
        db_session.flush()

        # 3. Parts
        existing_parts = {(pt.file_id, pt.part_index): pt for pt in db_session.query(FilePartModel).all()}
        for pt in scan_result["parts"]:
            key = (pt["file_id"], pt["part_index"])
            if key not in existing_parts:
                new_pt = FilePartModel(
                    id=pt.get("id") or str(uuid.uuid4()),
                    file_id=pt["file_id"],
                    part_index=pt["part_index"],
                    tg_message_id=pt.get("tg_message_id"),
                    part_size=pt.get("part_size", 0),
                    part_sha256=pt.get("part_sha256"),
                )
                db_session.add(new_pt)
                existing_parts[key] = new_pt
        db_session.commit()
