from datetime import datetime, timedelta, timezone
import os
import sys
import tempfile
import time
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import Base, get_db
from app.dependencies import _user_cache
from app.main import app
from app.models.sync import SyncItem, SyncRun
from app.models.user import User
from app.services.crypto import create_access_token, encrypt_session
from app.services.sync_service import batch_insert_sync_items, prune_old_sync_history


def _create_isolated_env():
    tmp_dir = tempfile.TemporaryDirectory()
    db_path = os.path.join(tmp_dir.name, "test_sync_p5.db").replace("\\", "/")
    test_engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})

    @event.listens_for(test_engine, "connect")
    def _pragmas(conn, _):
        cur = conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.close()

    Base.metadata.create_all(bind=test_engine)
    TestSession = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)

    def _override_get_db():
        db = TestSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_get_db
    return tmp_dir, test_engine, TestSession


def _create_user(TestSession, tg_id: int) -> tuple[int, dict[str, str]]:
    with TestSession() as db:
        user = User(
            telegram_user_id=tg_id,
            phone_number=f"+91{tg_id % 10**10:010d}",
            first_name="SyncTester",
            username=f"sync_tester_{tg_id}",
            session_encrypted=encrypt_session("dummy_sync_session"),
            storage_channel_id=tg_id,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
        user_id = user.id

    _user_cache.clear()
    token = create_access_token({"sub": str(user_id)})
    return user_id, {"Authorization": f"Bearer {token}"}


def test_sync_p5_100k_synthetic_run_summary_under_300ms_and_pagination():
    tmp_dir, test_engine, TestSession = _create_isolated_env()
    try:
        client = TestClient(app)

        user_id, auth_headers = _create_user(TestSession, 77755544411)
        run_id = str(uuid.uuid4())
        now = datetime.now(timezone.utc)

        with TestSession() as db_session:
            run = SyncRun(
                id=run_id,
                user_id=user_id,
                source="Pixel Camera Roll",
                source_id="dev-pixel-9",
                type="device",
                started_at=now - timedelta(minutes=8),
                finished_at=now - timedelta(minutes=2),
                status="completed",
                phase="done",
                total_count=100_000,
                synced_count=99_980,
                photo_count=95_000,
                video_count=4_980,
                bytes_total=512_000_000_000,
                failed_count=12,
                skipped_count=8,
            )
            db_session.add(run)
            db_session.commit()

            def _gen_items():
                for i in range(100_000):
                    is_fail = i < 12
                    is_skip = 12 <= i < 20
                    kind = "video" if i % 20 == 0 else "photo"
                    yield {
                        "id": str(uuid.uuid4()),
                        "run_id": run_id,
                        "user_id": user_id,
                        "file_ref": f"ref:{i}",
                        "name": f"IMG_{i:06d}.{'mp4' if kind == 'video' else 'jpg'}",
                        "kind": kind,
                        "size": 1024 + (i % 50000),
                        "status": "failed" if is_fail else ("skipped" if is_skip else "synced"),
                        "error_code": (["no_permission", "file_too_large", "telegram_wait", "network"][i % 4]) if is_fail else None,
                        "error_message": f"Simulated failure {i}" if is_fail else None,
                        "processed_at": now - timedelta(seconds=100_000 - i),
                    }

            inserted = batch_insert_sync_items(_gen_items(), batch_size=500, db=db_session)
            assert inserted == 100_000

        # Measure GET /sync/summary latency (< 300 ms budget after warmup)
        warmup = client.get("/api/sync/summary", headers=auth_headers)
        assert warmup.status_code == 200

        t0 = time.perf_counter()
        summary_res = client.get("/api/sync/summary", headers=auth_headers)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        assert summary_res.status_code == 200
        summary = summary_res.json()
        assert summary["attention_count"] == 12
        assert summary["attention_by_error"]["no_permission"] == 3
        assert summary["attention_by_error"]["file_too_large"] == 3
        assert summary["attention_by_error"]["telegram_wait"] == 3
        assert summary["attention_by_error"]["network"] == 3
        assert summary["totals"]["runs"] >= 1
        assert elapsed_ms < 300.0, f"GET /sync/summary took {elapsed_ms:.1f}ms (> 300ms budget)"

        # Verify /sync/active never returns finished rows and caps at <= 20
        active_res = client.get("/api/sync/active", headers=auth_headers)
        assert active_res.status_code == 200
        assert len(active_res.json()["items"]) <= 20

        # Verify /sync/runs returns run summary
        runs_res = client.get("/api/sync/runs", headers=auth_headers)
        assert runs_res.status_code == 200
        assert any(r["id"] == run_id and r["synced_count"] == 99_980 for r in runs_res.json()["runs"])

        # Verify /sync/runs/{id} facet counts
        detail_res = client.get(f"/api/sync/runs/{run_id}", headers=auth_headers)
        assert detail_res.status_code == 200
        detail = detail_res.json()
        assert detail["status_counts"]["synced"] == 99_980
        assert detail["status_counts"]["failed"] == 12
        assert detail["status_counts"]["skipped"] == 8

        # Cursor pagination + search + kind/status filters on 100k rows
        p1 = client.get(f"/api/sync/runs/{run_id}/items?kind=video&limit=50", headers=auth_headers)
        assert p1.status_code == 200
        d1 = p1.json()
        assert len(d1["items"]) == 50
        assert all(it["kind"] == "video" for it in d1["items"])
        assert d1["has_more"] is True and d1["next_cursor"]

        p2 = client.get(
            f"/api/sync/runs/{run_id}/items?kind=video&limit=50&cursor={d1['next_cursor']}",
            headers=auth_headers,
        )
        assert p2.status_code == 200
        d2 = p2.json()
        assert len(d2["items"]) == 50
        assert {x["id"] for x in d1["items"]}.isdisjoint({x["id"] for x in d2["items"]})

        q_res = client.get(f"/api/sync/runs/{run_id}/items?q=IMG_09999", headers=auth_headers)
        assert q_res.status_code == 200
        assert len(q_res.json()["items"]) >= 10
    finally:
        app.dependency_overrides.clear()
        test_engine.dispose()
        import shutil
        shutil.rmtree(tmp_dir.name, ignore_errors=True)


def test_sync_p5_attention_retry_skip_device_report_and_pruning():
    tmp_dir, test_engine, TestSession = _create_isolated_env()
    try:
        client = TestClient(app)
        user_id, auth_headers = _create_user(TestSession, 77755544422)

        report_res = client.post(
            "/api/sync/device-run",
            headers=auth_headers,
            json={
                "device_id": "oneplus-12-test",
                "device_name": "OnePlus 12",
                "status": "completed",
                "phase": "done",
                "total_count": 3,
                "synced_count": 1,
                "photo_count": 1,
                "failed_count": 2,
                "bytes_total": 4096,
                "items": [
                    {"name": "ok.jpg", "kind": "photo", "size": 4096, "status": "synced"},
                    {"name": "blocked.jpg", "kind": "photo", "size": 1024, "status": "failed", "error_message": "READ_MEDIA permission denied"},
                    {"name": "huge.mp4", "kind": "video", "size": 9999999, "status": "failed", "error_message": "File too large (> 2GB)"},
                ],
            },
        )
        assert report_res.status_code == 200
        run_data = report_res.json()
        assert run_data["type"] == "device"

        att_res = client.get("/api/sync/attention", headers=auth_headers)
        assert att_res.status_code == 200
        att = att_res.json()
        assert att["total"] == 2
        assert att["groups"]["no_permission"] == 1
        assert att["groups"]["file_too_large"] == 1

        perm_item = next(it for it in att["items"] if it["error_code"] == "no_permission")
        retry_res = client.post("/api/sync/retry", headers=auth_headers, json={"item_ids": [perm_item["id"]]})
        assert retry_res.status_code == 200
        assert retry_res.json()["retried_count"] == 1

        skip_res = client.post("/api/sync/attention/skip", headers=auth_headers, json={"all_attention": True})
        assert skip_res.status_code == 200
        assert skip_res.json()["skipped_count"] == 1

        att_after = client.get("/api/sync/attention", headers=auth_headers).json()
        assert att_after["total"] == 0

        very_old = datetime.now(timezone.utc) - timedelta(days=95)
        mid_old = datetime.now(timezone.utc) - timedelta(days=35)
        with TestSession() as db_session:
            db_session.add(SyncRun(
                id=str(uuid.uuid4()), user_id=user_id, source="Old Run", type="import",
                started_at=very_old, finished_at=very_old, status="completed", phase="done"
            ))
            db_session.add(SyncItem(
                id=str(uuid.uuid4()), run_id=run_data["id"], user_id=user_id,
                name="stale_entry.jpg", kind="photo", size=100, status="synced", processed_at=mid_old
            ))
            db_session.commit()

            pruned = prune_old_sync_history(run_retention_days=90, item_retention_days=30, db=db_session)
            assert pruned["deleted_runs"] >= 1
            assert pruned["deleted_items"] >= 1
    finally:
        app.dependency_overrides.clear()
        test_engine.dispose()
        import shutil
        shutil.rmtree(tmp_dir.name, ignore_errors=True)
