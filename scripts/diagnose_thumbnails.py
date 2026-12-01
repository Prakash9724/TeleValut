#!/usr/bin/env python3
"""
Step 0: Diagnostic script for TeleVault thumbnail subsystem.
Picks 30 random files across sources and mime types, checks DB state, disk cache,
and executes HTTP requests to /files/{id}/thumbnail?size=sm to record response codes,
sizes, latencies, and errors.
"""

import os
import sys
import time
import random
from typing import List, Dict, Any

# Ensure backend is on sys.path
BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

# Change cwd to backend directory for relative paths
os.chdir(BASE_DIR)

from sqlalchemy import func
from app.config import get_settings
from app.database import SessionLocal
from app.models.file import File as FileModel
from app.models.user import User
from app.services.crypto import create_access_token
from app.main import app
from starlette.testclient import TestClient

DERIVED_ROOT = os.path.join(BASE_DIR, "data", "derived")

def main():
    print("=" * 80)
    print("TeleVault Thumbnail Subsystem Diagnostics (Evidence-First)")
    print("=" * 80)

    with SessionLocal() as db:
        user = db.query(User).filter(User.id == 1).first()
        if not user:
            user = db.query(User).first()
        if not user:
            print("ERROR: No users found in database.")
            sys.exit(1)

        print(f"User: id={user.id}, username={user.username}, tg_user_id={user.telegram_user_id}")
        token = create_access_token({"sub": str(user.id)})

        # Aggregate counts
        total_files = db.query(FileModel).count()
        status_counts = dict(
            db.query(FileModel.thumbnail_status, func.count(FileModel.id))
            .group_by(FileModel.thumbnail_status)
            .all()
        )
        source_counts = dict(
            db.query(FileModel.source, func.count(FileModel.id))
            .group_by(FileModel.source)
            .all()
        )

        print(f"Total files in DB: {total_files}")
        print(f"Thumbnail statuses in DB: {status_counts}")
        print(f"File sources in DB: {source_counts}")

        # Pick 30 random files: mix of uploaded & imported, photos, videos, documents
        uploaded_photos = db.query(FileModel).filter(
            FileModel.source == "uploaded", FileModel.mime_type.like("image/%")
        ).all()
        uploaded_videos = db.query(FileModel).filter(
            FileModel.source == "uploaded", FileModel.mime_type.like("video/%")
        ).all()
        uploaded_docs = db.query(FileModel).filter(
            FileModel.source == "uploaded", ~FileModel.mime_type.like("image/%"), ~FileModel.mime_type.like("video/%")
        ).all()

        imported_photos = db.query(FileModel).filter(
            FileModel.source == "imported", FileModel.mime_type.like("image/%")
        ).all()
        imported_videos = db.query(FileModel).filter(
            FileModel.source == "imported", FileModel.mime_type.like("video/%")
        ).all()
        imported_docs = db.query(FileModel).filter(
            FileModel.source == "imported", ~FileModel.mime_type.like("image/%"), ~FileModel.mime_type.like("video/%")
        ).all()

        pools = [
            ("Uploaded Photos", uploaded_photos, 6),
            ("Uploaded Videos", uploaded_videos, 4),
            ("Uploaded Docs", uploaded_docs, 4),
            ("Imported Photos", imported_photos, 8),
            ("Imported Videos", imported_videos, 4),
            ("Imported Docs", imported_docs, 4),
        ]

        selected_files: List[FileModel] = []
        for name, pool, count in pools:
            if pool:
                sample_n = min(len(pool), count)
                selected_files.extend(random.sample(pool, sample_n))

        # If less than 30, fill up with any remaining files
        if len(selected_files) < 30 and total_files > len(selected_files):
            existing_ids = {f.id for f in selected_files}
            remaining = db.query(FileModel).filter(~FileModel.id.in_(existing_ids)).all()
            needed = min(30 - len(selected_files), len(remaining))
            if needed > 0:
                selected_files.extend(random.sample(remaining, needed))

        print(f"\nPicked {len(selected_files)} files for sampling.")

    # Initialize TestClient to hit /files/{id}/thumbnail?size=sm using the user's auth token
    client = TestClient(app, base_url="http://127.0.0.1:8000")
    headers = {"Authorization": f"Bearer {token}"}

    results = []
    response_times = []
    status_codes = {}

    for f in selected_files:
        # Check derived disk files
        f_dir = os.path.join(DERIVED_ROOT, f.id)
        tiny_exists = os.path.exists(os.path.join(f_dir, "tiny.webp"))
        sm_exists = os.path.exists(os.path.join(f_dir, "sm.webp"))
        md_exists = os.path.exists(os.path.join(f_dir, "md.webp"))
        prev_exists = os.path.exists(os.path.join(f_dir, "preview.webp"))

        disk_summary = []
        if tiny_exists: disk_summary.append("tiny")
        if sm_exists: disk_summary.append("sm")
        if md_exists: disk_summary.append("md")
        if prev_exists: disk_summary.append("prev")
        disk_str = "+".join(disk_summary) if disk_summary else "none"

        # Make HTTP request
        t0 = time.perf_counter()
        # Test with query token or auth header
        res = client.get(f"/files/{f.id}/thumbnail?size=sm", headers=headers)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        status_codes[res.status_code] = status_codes.get(res.status_code, 0) + 1
        response_times.append(elapsed_ms)
        content_len = len(res.content)

        last_err = (f.thumbnail_last_error or "-")[:40]
        if f.thumbnail_last_error and len(f.thumbnail_last_error) > 40:
            last_err += "..."

        results.append({
            "id": f.id[:8] + "...",
            "full_id": f.id,
            "name": f.name[:20],
            "mime": f.mime_type[:15],
            "source": f.source,
            "db_status": f.thumbnail_status,
            "attempts": f.thumbnail_attempts or 0,
            "disk": disk_str,
            "http_status": res.status_code,
            "bytes": content_len,
            "latency_ms": round(elapsed_ms, 1),
            "last_error": last_err,
        })

    # Print Table
    print("\n" + "=" * 120)
    print(f"| {'ID':<11} | {'Name':<20} | {'Mime':<15} | {'Src':<8} | {'DB Status':<9} | {'Att':<3} | {'Disk':<10} | {'HTTP':<4} | {'Bytes':<7} | {'Time(ms)':<8} | {'Last Error':<35} |")
    print("|" + "-" * 13 + "|" + "-" * 22 + "|" + "-" * 17 + "|" + "-" * 10 + "|" + "-" * 11 + "|" + "-" * 5 + "|" + "-" * 12 + "|" + "-" * 6 + "|" + "-" * 9 + "|" + "-" * 10 + "|" + "-" * 37 + "|")

    for r in results:
        print(f"| {r['id']:<11} | {r['name']:<20} | {r['mime']:<15} | {r['source']:<8} | {r['db_status']:<9} | {r['attempts']:<3} | {r['disk']:<10} | {r['http_status']:<4} | {r['bytes']:<7} | {r['latency_ms']:<8} | {r['last_error']:<35} |")
    print("=" * 120)

    # Summary Statistics
    avg_latency = sum(response_times) / len(response_times) if response_times else 0
    max_latency = max(response_times) if response_times else 0
    min_latency = min(response_times) if response_times else 0

    print("\nDIAGNOSTIC SUMMARY:")
    print(f"- HTTP Status breakdown: {status_codes}")
    print(f"- Latency: min={min_latency:.1f}ms, avg={avg_latency:.1f}ms, max={max_latency:.1f}ms")
    print(f"- Files with derived disks: {sum(1 for r in results if r['disk'] != 'none')}/{len(results)}")
    print(f"- Files with DB status ready: {sum(1 for r in results if r['db_status'] == 'ready')}/{len(results)}")
    print(f"- Files with DB status pending: {sum(1 for r in results if r['db_status'] == 'pending')}/{len(results)}")
    print(f"- Files with DB status failed: {sum(1 for r in results if r['db_status'] == 'failed')}/{len(results)}")

    # Check query param token authentication as well
    sample_id = selected_files[0].id
    res_query_auth = client.get(f"/files/{sample_id}/thumbnail?size=sm&token={token}")
    print(f"\nAuthentication check with query param '?token=': status={res_query_auth.status_code}")

    res_no_auth = client.get(f"/files/{sample_id}/thumbnail?size=sm")
    print(f"Authentication check with NO auth headers or query: status={res_no_auth.status_code}")

if __name__ == "__main__":
    main()
