"""
CLI tool for TeleVault self-healing index rebuild.

Usage:
  python -m app.tools.rebuild_index --channel <id> [--dry-run] [--into <new db>] [--passphrase ...]
"""

import argparse
import asyncio
import getpass
import logging
import os
import sys

# Ensure backend root is on sys.path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from app.database import Base, SessionLocal
from app.models.user import User
from app.models.file import File
from app.models.folder import Folder
from app.models.file_part import FilePart
from app.services.rebuild_engine import RebuildEngine
from app.services.telegram_client import get_user_client_from_session, resolve_channel_peer

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("televault.rebuild_tool")


def resolve_passphrase(args) -> Optional[str]:
    """
    Safely resolves passphrase without ever exposing it in process argv.
    Order of precedence:
    1. --passphrase-env <VAR>
    2. --passphrase-file <PATH>
    3. TELEVAULT_PASSPHRASE env var
    4. Interactive prompt via getpass (if stdin is a tty)
    """
    if getattr(args, "passphrase_env", None):
        val = os.environ.get(args.passphrase_env)
        if val:
            return val.strip()

    if getattr(args, "passphrase_file", None):
        if os.path.exists(args.passphrase_file):
            with open(args.passphrase_file, "r", encoding="utf-8") as f:
                return f.read().strip()

    if os.environ.get("TELEVAULT_PASSPHRASE"):
        return os.environ["TELEVAULT_PASSPHRASE"].strip()

    if sys.stdin.isatty():
        try:
            return getpass.getpass("Enter vault passphrase (hidden): ")
        except (KeyboardInterrupt, EOFError):
            return None

    return None


async def async_main(args):
    # Determine user and database target
    target_engine = None
    target_session_factory = None
    passphrase = resolve_passphrase(args)

    if args.into:
        logger.info(f"Rebuilding into target database: {args.into}")
        db_url = f"sqlite:///{args.into}" if not args.into.startswith("sqlite") else args.into
        target_engine = create_engine(db_url, connect_args={"check_same_thread": False})
        Base.metadata.create_all(bind=target_engine)
        target_session_factory = sessionmaker(autocommit=False, autoflush=False, bind=target_engine)
    else:
        target_session_factory = SessionLocal

    # Get user by channel or first user
    user_data = None
    with SessionLocal() as db:
        if args.channel:
            u = db.query(User).filter(User.storage_channel_id == int(args.channel)).first()
            if not u:
                u = db.query(User).first()
        else:
            u = db.query(User).first()

        if not u:
            logger.error("No TeleVault user found in database. Exiting.")
            sys.exit(1)

        user_data = {
            "id": u.id,
            "session_encrypted": u.session_encrypted,
            "storage_channel_id": int(args.channel) if args.channel else u.storage_channel_id,
            "storage_channel_access_hash": u.storage_channel_access_hash,
        }

    logger.info(f"Connecting to Telegram for user {user_data['id']}...")
    client = await get_user_client_from_session(user_data["id"], user_data["session_encrypted"])
    channel_peer = await resolve_channel_peer(
        client, user_data["storage_channel_id"], user_data.get("storage_channel_access_hash")
    )

    engine = RebuildEngine(client=client, channel_peer=channel_peer, passphrase=passphrase)

    async def _progress(cur, tot, msg):
        logger.info(f"[{cur}/{tot}%] {msg}")

    logger.info("Scanning channel and replaying logs...")
    scan_result = await engine.scan_channel(user_id=user_data["id"], progress_cb=_progress)

    print("\n" + "=" * 60)
    print("REBUILD SCAN REPORT")
    print("=" * 60)
    print(f"Vault ID:                 {scan_result.get('vault_id')}")
    print(f"Checkpoint Loaded:        {scan_result.get('checkpoint_loaded')}")
    print(f"High Water Message ID:    {scan_result.get('high_water_message_id')}")
    print(f"Replayed Log Messages:    {scan_result.get('replayed_log_messages')}")
    print(f"Total Folders Found:      {scan_result.get('total_folders')}")
    print(f"Total Files Found:        {scan_result.get('total_files')}")
    print(f"Total Parts Found:        {scan_result.get('total_parts')}")
    print(f"Unknown Files Ignored:    {scan_result.get('unknown_files_count')}")
    print("=" * 60)

    if args.dry_run:
        print("\n[DRY RUN] No database modifications were made.")
        return

    print("\nApplying reconstructed data to database...")
    with target_session_factory() as db:
        await engine.apply_to_database(scan_result, db, user_id=user_data["id"])

    print("Rebuild successfully applied to database!")


def main():
    parser = argparse.ArgumentParser(description="TeleVault Index Rebuild Tool")
    parser.add_argument("--channel", type=str, help="Target storage channel ID", required=False)
    parser.add_argument("--dry-run", action="store_true", help="Print diff without modifying DB")
    parser.add_argument("--into", type=str, help="Path to new SQLite DB file (optional)", required=False)
    parser.add_argument("--passphrase-env", type=str, help="Name of environment variable holding passphrase", required=False)
    parser.add_argument("--passphrase-file", type=str, help="Path to file holding passphrase", required=False)

    args = parser.parse_args()
    asyncio.run(async_main(args))


if __name__ == "__main__":
    main()
