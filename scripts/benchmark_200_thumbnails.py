#!/usr/bin/env python3
"""
Benchmarks latency of GET /files/{id}/thumbnail?size=sm across 200 requests.
Computes p50, p90, p95, p99, min, max, and avg.
Target: p50 < 30 ms, p95 < 90 ms on cached thumbnails.
"""

import os
import sys
import time
import statistics
import random

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
os.chdir(BASE_DIR)

from starlette.testclient import TestClient
from app.main import app
from app.database import SessionLocal
from app.models.file import File
from app.models.user import User
from app.services.crypto import create_access_token
from app.services.thumbnail_generator import get_thumbnail_path

def main():
    print("=" * 80)
    print("TeleVault 200-Request Thumbnail Latency Benchmark")
    print("=" * 80)

    with SessionLocal() as db:
        user = db.query(User).filter(User.id == 1).first() or db.query(User).first()
        if not user:
            print("No user found")
            sys.exit(1)
        token = create_access_token({"sub": str(user.id)})

        # Find files with derived thumbnails on disk
        all_ready = db.query(File).filter(File.thumbnail_status == "ready", File.user_id == user.id).all()
        cached_file_ids = [
            f.id for f in all_ready
            if get_thumbnail_path(f.id, "sm") and os.path.exists(get_thumbnail_path(f.id, "sm"))
        ]

        print(f"Found {len(cached_file_ids)} files with cached sm.webp on disk.")

        if not cached_file_ids:
            print("No cached thumbnails found to benchmark.")
            sys.exit(1)

        # Pick 200 sample IDs (with replacement if len < 200)
        sample_ids = [random.choice(cached_file_ids) for _ in range(200)]

    client = TestClient(app, base_url="http://127.0.0.1:8000")
    headers = {"Authorization": f"Bearer {token}"}

    # Warmup 5 requests
    for fid in sample_ids[:5]:
        client.get(f"/files/{fid}/thumbnail?size=sm", headers=headers)

    latencies = []
    status_codes = {}

    for fid in sample_ids:
        t0 = time.perf_counter()
        res = client.get(f"/files/{fid}/thumbnail?size=sm", headers=headers)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        latencies.append(elapsed_ms)
        status_codes[res.status_code] = status_codes.get(res.status_code, 0) + 1

    latencies.sort()
    n = len(latencies)
    p50 = latencies[int(n * 0.50)]
    p90 = latencies[int(n * 0.90)]
    p95 = latencies[int(n * 0.95)]
    p99 = latencies[int(n * 0.99)]
    avg_lat = statistics.mean(latencies)
    min_lat = min(latencies)
    max_lat = max(latencies)

    print("\nBENCHMARK RESULTS (200 Requests):")
    print(f"- Total Requests:  {n}")
    print(f"- Status Codes:    {status_codes}")
    print(f"- Min Latency:     {min_lat:.2f} ms")
    print(f"- Avg Latency:     {avg_lat:.2f} ms")
    print(f"- p50 Latency:     {p50:.2f} ms (Target: < 30 ms)")
    print(f"- p90 Latency:     {p90:.2f} ms")
    print(f"- p95 Latency:     {p95:.2f} ms (Target: < 90 ms)")
    print(f"- p99 Latency:     {p99:.2f} ms")
    print(f"- Max Latency:     {max_lat:.2f} ms")

    # Verify targets
    p50_ok = p50 < 30.0
    p95_ok = p95 < 90.0
    print(f"\nTarget Verification: p50 < 30ms -> {'PASSED' if p50_ok else 'FAILED'} ({p50:.2f}ms)")
    print(f"Target Verification: p95 < 90ms -> {'PASSED' if p95_ok else 'FAILED'} ({p95:.2f}ms)")

    # Also test ETag 304 conditional request latency
    test_id = sample_ids[0]
    res_200 = client.get(f"/files/{test_id}/thumbnail?size=sm", headers=headers)
    etag = res_200.headers.get("etag")
    etag_latencies = []
    if etag:
        for _ in range(50):
            t0 = time.perf_counter()
            r304 = client.get(f"/files/{test_id}/thumbnail?size=sm", headers={**headers, "if-none-match": etag})
            etag_latencies.append((time.perf_counter() - t0) * 1000.0)
            assert r304.status_code == 304
        print(f"\nConditional 304 Not Modified Latency (50 reqs): avg={statistics.mean(etag_latencies):.2f} ms, p95={sorted(etag_latencies)[int(50*0.95)]:.2f} ms")

if __name__ == "__main__":
    main()
