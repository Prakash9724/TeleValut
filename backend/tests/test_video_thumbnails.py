import io
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, init_db
from app.main import app
from app.models.file import File as FileModel
from app.models.user import User
from app.services.crypto import create_access_token, encrypt_session
from app.services.thumbnail_generator import (
    resolve_ffmpeg_binaries,
    check_capabilities,
    generate_thumbnails,
    get_thumbnail_path,
)
from app.services.thumbnail_worker import (
    RETRY_DELAY_SECONDS_BY_ATTEMPT,
    get_video_backfill_dry_run,
    process_telegram_file_thumbnails,
)

init_db()
client = TestClient(app)


def _run_ffmpeg(args: list[str], out_path: str):
    ffmpeg_bin, _ = resolve_ffmpeg_binaries()
    assert ffmpeg_bin, "ffmpeg must be installed to run video thumbnail tests"
    cmd = [ffmpeg_bin, "-y", "-hide_banner", "-loglevel", "error", *args, out_path]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    assert proc.returncode == 0, f"ffmpeg failed: {proc.stderr}"


def _make_test_user_and_headers(tg_id: int = 77744411122):
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.telegram_user_id == tg_id).first()
        if user:
            db.query(FileModel).filter(FileModel.user_id == user.id).delete()
            db.commit()
        else:
            user = User(
                telegram_user_id=tg_id,
                phone_number="+919777444111",
                first_name="VideoThumbTester",
                username="vid_thumb_tester",
                session_encrypted=encrypt_session("dummy_vid_thumb_session"),
                storage_channel_id=777444111,
                is_premium=False,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
        headers = {"Authorization": f"Bearer {create_access_token({'sub': str(user.id), 'tg_id': tg_id})}"}
        return user.id, headers
    finally:
        db.close()


def test_health_exposes_capabilities():
    caps = check_capabilities()
    assert caps["ffmpeg"] is True
    assert caps["ffprobe"] is True
    assert caps["pillow"] is True

    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert "capabilities" in body
    assert body["capabilities"]["ffmpeg"] is True
    assert body["capabilities"]["ffprobe"] is True
    assert body["capabilities"]["pillow"] is True


def test_real_video_containers_moov_at_end_rotated_and_short_clip():
    tmp_dir = tempfile.mkdtemp(prefix="tv_vid_tests_")
    try:
        # 1. Phone-style MP4 with moov atom at the END (no faststart)
        moov_end_mp4 = os.path.join(tmp_dir, "phone_moov_end.mp4")
        _run_ffmpeg(
            ["-f", "lavfi", "-i", "testsrc=duration=4:size=640x360:rate=24", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
            moov_end_mp4,
        )
        with open(moov_end_mp4, "rb") as f:
            raw = f.read()
        assert raw.rfind(b"moov") > raw.rfind(b"mdat"), "Expected moov atom after mdat in non-faststart MP4"

        fid1 = f"vid_moov_end_{uuid.uuid4().hex[:8]}"
        res1 = generate_thumbnails(moov_end_mp4, fid1, mime_type="video/mp4")
        assert res1["has_thumbnail"] is True
        assert res1["thumbnail_status"] == "ready"
        assert res1["duration_seconds"] is not None and res1["duration_seconds"] >= 3.5
        assert get_thumbnail_path(fid1, "md") is not None

        # 2. Rotated portrait video (displaymatrix rotation=90 on 640x360 source -> oriented 360x640)
        rot_mp4 = os.path.join(tmp_dir, "portrait_rot.mp4")
        _run_ffmpeg(
            [
                "-display_rotation:v:0", "90",
                "-f", "lavfi", "-i", "testsrc=duration=3:size=640x360:rate=24",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
            ],
            rot_mp4,
        )
        fid2 = f"vid_rot_{uuid.uuid4().hex[:8]}"
        res2 = generate_thumbnails(rot_mp4, fid2, mime_type="video/mp4")
        assert res2["has_thumbnail"] is True
        sm_path = get_thumbnail_path(fid2, "md")
        assert sm_path is not None
        with Image.open(sm_path) as im:
            assert im.height > im.width, f"Expected rotated portrait thumbnail, got {im.size}"

        # 3. HEVC .mov, MKV, WebM
        mov_path = os.path.join(tmp_dir, "sample.mov")
        _run_ffmpeg(
            ["-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=24", "-c:v", "libx265", "-tag:v", "hvc1", "-pix_fmt", "yuv420p"],
            mov_path,
        )
        mkv_path = os.path.join(tmp_dir, "sample.mkv")
        _run_ffmpeg(
            ["-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=24", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
            mkv_path,
        )
        webm_path = os.path.join(tmp_dir, "sample.webm")
        _run_ffmpeg(
            ["-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=24", "-c:v", "libvpx", "-b:v", "200k"],
            webm_path,
        )
        for idx, (vp, mime) in enumerate([(mov_path, "video/quicktime"), (mkv_path, "video/x-matroska"), (webm_path, "video/webm")]):
            fid = f"vid_fmt_{idx}_{uuid.uuid4().hex[:8]}"
            r = generate_thumbnails(vp, fid, mime_type=mime)
            assert r["has_thumbnail"] is True, f"Failed container {mime}: {r}"
            assert get_thumbnail_path(fid, "sm") is not None

        # 4. Audio-only .mp4 container -> fails gracefully with explicit reason
        audio_mp4 = os.path.join(tmp_dir, "audio_only.mp4")
        _run_ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac"], audio_mp4)
        fid_aud = f"vid_audio_only_{uuid.uuid4().hex[:8]}"
        r_aud = generate_thumbnails(audio_mp4, fid_aud, mime_type="video/mp4")
        assert r_aud["has_thumbnail"] is False
        assert r_aud["thumbnail_status"] == "failed"
        assert "Audio-only" in (r_aud.get("thumbnail_last_error") or "")

        # 5. Corrupted .mp4 -> fails cleanly without exception
        bad_mp4 = os.path.join(tmp_dir, "corrupt.mp4")
        with open(bad_mp4, "wb") as f:
            f.write(b"NOT_A_VALID_MP4_CONTAINER_HEADER_GARBAGE")
        fid_bad = f"vid_bad_{uuid.uuid4().hex[:8]}"
        r_bad = generate_thumbnails(bad_mp4, fid_bad, mime_type="video/mp4")
        assert r_bad["has_thumbnail"] is False
        assert r_bad["thumbnail_status"] == "failed"
        assert r_bad.get("thumbnail_last_error")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_never_404_endpoint_mobile_upload_retry_schedule_and_zero_404_scroll():
    uid, headers = _make_test_user_and_headers()

    assert RETRY_DELAY_SECONDS_BY_ATTEMPT[1] == 3600
    assert RETRY_DELAY_SECONDS_BY_ATTEMPT[2] == 21600
    assert RETRY_DELAY_SECONDS_BY_ATTEMPT[3] == 86400

    db = SessionLocal()
    created_ids = []
    try:
        # Pending video -> must return 202 (NOT 404)
        pending_id = str(uuid.uuid4())
        db.add(
            FileModel(
                id=pending_id,
                user_id=uid,
                name="pending_clip.mp4",
                size=1024 * 1024,
                mime_type="video/mp4",
                category="video",
                subtype="video",
                tg_message_id=910001,
                tg_channel_id=777444111,
                has_thumbnail=False,
                thumbnail_status="pending",
            )
        )
        # Failed video -> must return 204 + X-Thumb-Status: failed (NOT 404)
        failed_id = str(uuid.uuid4())
        db.add(
            FileModel(
                id=failed_id,
                user_id=uid,
                name="failed_clip.mp4",
                size=1024 * 1024,
                mime_type="video/mp4",
                category="video",
                subtype="video",
                tg_message_id=910002,
                tg_channel_id=777444111,
                has_thumbnail=False,
                thumbnail_status="failed",
                thumbnail_attempts=5,
                thumbnail_last_error="Audio-only stream",
            )
        )
        created_ids.extend([pending_id, failed_id])

        # Add 100 more videos to simulate a full Photos/Videos scroll
        for idx in range(100):
            vid = str(uuid.uuid4())
            created_ids.append(vid)
            db.add(
                FileModel(
                    id=vid,
                    user_id=uid,
                    name=f"scroll_vid_{idx}.mp4",
                    size=500000,
                    mime_type="video/mp4",
                    category="video",
                    subtype="video",
                    tg_message_id=920000 + idx,
                    tg_channel_id=777444111,
                    has_thumbnail=False,
                    thumbnail_status="pending" if idx % 2 == 0 else "failed",
                )
            )
        db.commit()

        # Verify /health & dry-run backfill
        dry = get_video_backfill_dry_run(db, uid)
        assert dry["videos_only"] is True
        assert dry["total_eligible"] >= 102

        dry_res = client.post("/api/thumbnails/backfill?dry_run=true&videos_only=true", headers=headers)
        assert dry_res.status_code == 200
        assert dry_res.json()["dry_run"] is True
        assert dry_res.json()["total_eligible"] >= 102

        # Verify 202 vs 204
        r_pend = client.get(f"/api/files/{pending_id}/thumbnail?size=md", headers=headers)
        assert r_pend.status_code == 202
        assert r_pend.headers.get("X-Thumb-Status") == "pending"

        r_fail = client.get(f"/api/files/{failed_id}/thumbnail?size=md", headers=headers)
        assert r_fail.status_code == 204
        assert r_fail.headers.get("X-Thumb-Status") == "failed"

        # Verify POST /api/files/{id}/thumbnail rejects > 512KB and accepts valid JPEG
        oversize = io.BytesIO(b"x" * (520 * 1024))
        r_big = client.post(
            f"/api/files/{pending_id}/thumbnail",
            headers=headers,
            files={"file": ("thumb.jpg", oversize, "image/jpeg")},
        )
        assert r_big.status_code == 413

        im = Image.new("RGB", (320, 180), color=(20, 120, 210))
        buf = io.BytesIO()
        im.save(buf, format="JPEG", quality=85)
        buf.seek(0)
        r_up = client.post(
            f"/api/files/{pending_id}/thumbnail",
            headers=headers,
            files={"file": ("thumb.jpg", buf, "image/jpeg")},
        )
        assert r_up.status_code == 200
        assert r_up.json()["thumbnail_status"] == "ready"

        r_ready = client.get(f"/api/files/{pending_id}/thumbnail?size=md", headers=headers)
        assert r_ready.status_code == 200
        assert r_ready.headers.get("content-type", "").startswith("image/")

        # Simulate scrolling Photos/Videos endpoint + loading every thumbnail: ZERO 404s!
        cursor = None
        seen = 0
        while True:
            params = {"category": "video", "limit": 60}
            if cursor:
                params["cursor"] = cursor
            page = client.get("/api/photos", params=params, headers=headers)
            assert page.status_code == 200
            pdata = page.json()
            for item in pdata["files"]:
                seen += 1
                tr = client.get(f"/api/files/{item['id']}/thumbnail?size=md", headers=headers)
                assert tr.status_code != 404, f"Unexpected 404 for {item['id']}"
                assert tr.status_code in (200, 202, 204)
            if not pdata.get("has_more"):
                break
            cursor = pdata.get("next_cursor")
        assert seen >= 102
    finally:
        db.query(FileModel).filter(FileModel.user_id == uid).delete()
        db.commit()
        db.close()


@pytest.mark.asyncio
async def test_1gb_sparse_video_tail_range_extraction():
    import struct
    uid, _ = _make_test_user_and_headers(77744411133)
    tmp_dir = tempfile.mkdtemp(prefix="tv_1gb_")
    db = SessionLocal()
    try:
        # Build a real 2s mp4 (ftyp + mdat + moov). Since moov is at the end right after mdat,
        # inserting a huge 64-bit `free` atom between mdat and moov puts moov at offset ~1 GB
        # while all stco/co64 offsets pointing into mdat inside [0..8MB] remain untouched!
        src_mp4 = os.path.join(tmp_dir, "real_moov_end.mp4")
        _run_ffmpeg(
            ["-f", "lavfi", "-i", "testsrc=duration=2:size=320x180:rate=15", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
            src_mp4,
        )
        with open(src_mp4, "rb") as f:
            raw = f.read()
        moov_idx = raw.rfind(b"moov") - 4
        assert moov_idx > 0
        head_prefix = raw[:moov_idx]
        moov_box = raw[moov_idx:]

        virtual_1gb = 1024 * 1024 * 1024
        free_size = virtual_1gb - len(head_prefix) - len(moov_box)
        free_header = struct.pack(">I4sQ", 1, b"free", free_size)
        head_chunk = head_prefix + free_header
        tail_offset = virtual_1gb - (8 * 1024 * 1024)
        pad_before_moov = (virtual_1gb - len(moov_box)) - tail_offset
        tail_chunk = (b"\x00" * pad_before_moov) + moov_box

        vid_id = str(uuid.uuid4())
        rec = FileModel(
            id=vid_id,
            user_id=uid,
            name="huge_1gb_video.mp4",
            size=virtual_1gb,
            mime_type="video/mp4",
            category="video",
            subtype="video",
            tg_message_id=930001,
            tg_channel_id=777444111,
            has_thumbnail=False,
            thumbnail_status="pending",
        )
        db.add(rec)
        db.commit()
        db.close()

        class FakeTgClient:
            def __init__(self):
                self.full_download_called = False
                self.offsets_requested = []

            async def get_messages(self, peer, ids=None):
                doc = SimpleNamespace(size=virtual_1gb, thumbs=None, attributes=[])
                return SimpleNamespace(media=object(), photo=None, document=doc, file=doc)

            async def iter_download(self, media, offset=0, limit=0, chunk_size=0):
                self.offsets_requested.append(offset)
                data = head_chunk if offset == 0 else tail_chunk
                yield data

            async def download_media(self, *args, **kwargs):
                self.full_download_called = True
                raise AssertionError("Full download must NOT be called for 1 GB sparse video")

        fake_client = FakeTgClient()

        with patch("app.services.thumbnail_worker.get_user_client_from_session", new=AsyncMock(return_value=fake_client)), \
             patch("app.services.thumbnail_worker.resolve_channel_peer", new=AsyncMock(return_value="chan")), \
             patch("app.services.sse_broker.sse_broker.publish_user_event", new=AsyncMock()):
            await process_telegram_file_thumbnails(vid_id, priority_level=2)

        assert fake_client.full_download_called is False
        assert fake_client.offsets_requested == [0, tail_offset]
        db = SessionLocal()
        updated = db.query(FileModel).filter(FileModel.id == vid_id).first()
        assert updated is not None
        assert updated.thumbnail_status == "ready", f"Unexpected error: {updated.thumbnail_last_error}"
        assert updated.has_thumbnail is True
        assert get_thumbnail_path(vid_id, "md") is not None
    finally:
        db2 = SessionLocal()
        db2.query(FileModel).filter(FileModel.user_id == uid).delete()
        db2.commit()
        db2.close()
        shutil.rmtree(tmp_dir, ignore_errors=True)
