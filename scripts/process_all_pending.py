import asyncio
import os
import sys

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
os.chdir(BASE_DIR)

from app.database import SessionLocal
from app.models.file import File
from app.services.thumbnail_worker import process_telegram_file_thumbnails

async def main():
    print("Processing all remaining pending files...")
    with SessionLocal() as db:
        pending = db.query(File.id).filter(File.thumbnail_status == "pending").all()
        fids = [p[0] for p in pending]

    print(f"Found {len(fids)} pending files to process.")
    for i, fid in enumerate(fids, 1):
        print(f"[{i}/{len(fids)}] Processing {fid}...")
        try:
            await process_telegram_file_thumbnails(fid, priority_level=1)
        except Exception as e:
            print(f"Error on {fid}: {e}")

    with SessionLocal() as db:
        from sqlalchemy import func
        counts = dict(db.query(File.thumbnail_status, func.count(File.id)).group_by(File.thumbnail_status).all())
        print("\nFinal DB Thumbnail Statuses:", counts)

if __name__ == "__main__":
    asyncio.run(main())
