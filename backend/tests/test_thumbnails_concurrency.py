import asyncio
from datetime import datetime, timezone
import os
import sys
import tempfile
import uuid
from unittest.mock import AsyncMock, patch, MagicMock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, init_db
from app.models.file import File as FileModel
from app.models.user import User
from app.services.thumbnail_worker import (
    enqueue_thumbnails_batch,
    get_thumbnail_status_counts,
    retry_all_failed_thumbnails,
    start_thumbnail_workers,
    stop_thumbnail_workers,
    _get_queue,
)

init_db()


def test_200_concurrent_thumbnails_no_queuepool_timeout():
    """
    Simulates 200 thumbnail generation requests while performing concurrent
    folder/file database queries. Asserts that the 3-phase session model and
    bounded worker pool prevent QueuePool exhaustion and TimeoutErrors.
    """
    async def _run():
        user_id = 9999
        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                user = User(
                    id=user_id,
                    telegram_user_id=99999999,
                    username="test_concurrency_user",
                    session_encrypted="dummy_encrypted_session",
                    storage_channel_id=123456
                )
                db.add(user)
                db.commit()

            file_ids = [f"test_batch_thumb_{i}_{uuid.uuid4().hex[:6]}" for i in range(200)]
            for i, fid in enumerate(file_ids):
                file_rec = FileModel(
                    id=fid,
                    user_id=user_id,
                    name=f"photo_{fid}.jpg",
                    size=10240,
                    mime_type="image/jpeg",
                    tg_message_id=1000 + i,
                    tg_channel_id=123456,
                    thumbnail_status="pending",
                    thumbnail_attempts=0
                )
                db.add(file_rec)
            db.commit()

        # Create a temporary file to act as the downloaded image
        with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
            tmp.write(b"fake_image_bytes_for_testing")
            dummy_image_path = tmp.name

        mock_msg = MagicMock()
        mock_msg.media = True
        mock_msg.document = None

        mock_client = AsyncMock()
        mock_client.get_messages = AsyncMock(return_value=mock_msg)

        async def mock_execute_download(*args, **kwargs):
            return dummy_image_path

        mock_meta = {
            "has_thumbnail": True,
            "thumbnail_status": "ready",
            "width": 1920,
            "height": 1080,
            "aspect_ratio": 1.777,
            "dominant_color": "#2a4b7c",
            "blurhash": "L6PZfSi_.AyE_3t7t7R**0o#DgR4"
        }

        try:
            with patch("app.services.thumbnail_worker.sweep_and_enqueue_pending_and_failed", AsyncMock(return_value=0)), \
                 patch("app.services.thumbnail_worker.get_user_client_from_session", return_value=mock_client), \
                 patch("app.services.thumbnail_worker.resolve_channel_peer", AsyncMock(return_value="peer")), \
                 patch("app.services.thumbnail_worker.download_manager.execute_download", side_effect=mock_execute_download), \
                 patch("app.services.thumbnail_worker.generate_thumbnails", return_value=mock_meta):

                # 1. Start background thumbnail workers (4 workers, without DB sweep)
                start_thumbnail_workers(sweep=False)

                # 2. Enqueue all 200 items in batch (Priority 3 = IMPORT_BACKFILL)
                enqueued_count = await enqueue_thumbnails_batch(file_ids, priority=3)
                assert enqueued_count == 200

                # 3. Concurrently simulate active user requests (listing files/folders)
                query_errors = []

                async def simulate_ui_traffic():
                    for _ in range(50):
                        try:
                            with SessionLocal() as db:
                                _ = db.query(FileModel.id).filter(FileModel.user_id == user_id).limit(20).all()
                            await asyncio.sleep(0.002)
                        except Exception as e:
                            query_errors.append(e)

                # Run UI traffic concurrent with worker processing
                await simulate_ui_traffic()

                # 4. Wait for queue to drain
                q = _get_queue()
                timeout = 15.0
                start = asyncio.get_event_loop().time()
                while q.qsize() > 0:
                    if asyncio.get_event_loop().time() - start > timeout:
                        break
                    await asyncio.sleep(0.05)

                # Allow workers to finish any in-flight write phase
                await asyncio.sleep(0.3)
                await stop_thumbnail_workers()

            # 5. Assertions: Zero QueuePool timeouts, zero errors during concurrent queries
            assert len(query_errors) == 0, f"Database query errors occurred during concurrent processing: {query_errors}"

            # 6. Check that file records were processed
            with SessionLocal() as db:
                processed_files = db.query(FileModel).filter(FileModel.id.in_(file_ids)).all()
                ready_count = sum(1 for f in processed_files if f.thumbnail_status == "ready")
                assert ready_count == 200, f"Expected all 200 files to be processed to ready, got {ready_count}"

                # Verify 3-phase written metadata
                sample = processed_files[0]
                assert sample.thumbnail_status == "ready"
                assert sample.width == 1920
                assert sample.height == 1080
                assert sample.dominant_color == "#2a4b7c"

        finally:
            if os.path.exists(dummy_image_path):
                try:
                    os.remove(dummy_image_path)
                except OSError:
                    pass
            with SessionLocal() as db:
                db.query(FileModel).filter(FileModel.id.in_(file_ids)).delete(synchronize_session=False)
                db.commit()

    asyncio.run(_run())


def test_thumbnail_failure_and_exponential_backoff():
    """Tests that errors trigger exponential backoff and recovery resets them."""
    async def _run():
        file_id = f"test_fail_backoff_{uuid.uuid4().hex[:6]}"
        user_id = 9998

        with SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user:
                db.add(User(id=user_id, telegram_user_id=88888, session_encrypted="enc", storage_channel_id=123))
                db.commit()

            f = FileModel(
                id=file_id,
                user_id=user_id,
                name="fail_test.jpg",
                size=5000,
                mime_type="image/jpeg",
                tg_message_id=9999,
                tg_channel_id=123,
                thumbnail_status="pending",
                thumbnail_attempts=0
            )
            db.add(f)
            db.commit()

        try:
            from app.services.thumbnail_worker import process_telegram_file_thumbnails

            # Call with mock that raises an exception during Phase B
            with patch("app.services.thumbnail_worker.get_user_client_from_session", side_effect=RuntimeError("Simulated Telegram Error")):
                await process_telegram_file_thumbnails(file_id, priority_level=3)

            # Verify exponential backoff recorded in Phase C
            with SessionLocal() as db:
                rec = db.query(FileModel).filter(FileModel.id == file_id).first()
                assert rec.thumbnail_status == "failed"
                assert rec.thumbnail_attempts == 1
                assert "Simulated Telegram Error" in (rec.thumbnail_last_error or "")
                assert rec.thumbnail_next_retry_at is not None

            # Verify retry_all_failed_thumbnails resets status
            with patch("app.services.thumbnail_worker.sweep_and_enqueue_pending_and_failed", AsyncMock(return_value=0)):
                updated = retry_all_failed_thumbnails()
                assert updated >= 1

            with SessionLocal() as db:
                rec = db.query(FileModel).filter(FileModel.id == file_id).first()
                assert rec.thumbnail_status == "pending"
                assert rec.thumbnail_attempts == 0
                assert rec.thumbnail_last_error is None
                assert rec.thumbnail_next_retry_at is None

        finally:
            with SessionLocal() as db:
                db.query(FileModel).filter(FileModel.id == file_id).delete()
                db.commit()

    asyncio.run(_run())


def test_thumbnail_router_status_and_retry():
    """Tests GET /thumbnails/status and POST /thumbnails/retry-failed."""
    from fastapi.testclient import TestClient
    from app.main import app
    from app.routers.auth import get_current_user

    dummy_user = User(id=9997, telegram_user_id=77777, session_encrypted="enc")
    app.dependency_overrides[get_current_user] = lambda: dummy_user
    try:
        with patch("app.services.thumbnail_worker.sweep_and_enqueue_pending_and_failed", AsyncMock(return_value=0)):
            client = TestClient(app)
            res = client.get("/thumbnails/status")
            assert res.status_code == 200
            data = res.json()
            assert "pending" in data
            assert "ready" in data
            assert "queue_size" in data
            assert "worker_limit" in data
            assert data["worker_limit"] == 4

            res_retry = client.post("/thumbnails/retry-failed")
            assert res_retry.status_code == 200
            data_retry = res_retry.json()
            assert "retried_count" in data_retry
            assert "status" in data_retry
    finally:
        app.dependency_overrides.pop(get_current_user, None)
