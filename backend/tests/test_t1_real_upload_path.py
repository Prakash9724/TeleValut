"""
Integration tests for Real HTTP Upload Path (Feature T1-1).

Proves through FastAPI TestClient (HTTP API endpoints):
1. Normal single-part upload (POST /api/files/upload) writes valid TV1 caption.
2. Chunked / multi-part upload (POST /api/uploads/init, chunk, complete) writes TV1 caption on every part.
3. Captions conform to the 1000-char budget and parse correctly.
4. Imported files leave external message captions untouched.
"""

import io
import json
import os
import random
import sys
import uuid
import pytest
from unittest.mock import AsyncMock, patch, MagicMock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient
from app.main import app
from app.database import SessionLocal
from app.models.user import User
from app.models.file import File as FileModel
from app.models.import_source import ImportSource
from app.services.caption_metadata import parse_caption
from app.dependencies import get_current_user


client = TestClient(app)

_test_user = None

def get_or_create_test_user():
    global _test_user
    with SessionLocal() as db:
        user = db.query(User).filter(User.phone_number == "+919999900001").first()
        if not user:
            user = User(
                telegram_user_id=88880001,
                phone_number="+919999900001",
                first_name="UploadTester",
                storage_channel_id=-1001234567890,
                storage_channel_access_hash="123456789012345",
                session_encrypted="fake_encrypted_session_val",
                caption_privacy="readable",
            )
            db.add(user)
            db.commit()
            db.refresh(user)
        _test_user = user
        return user


@pytest.fixture(autouse=True)
def override_user():
    user = get_or_create_test_user()
    app.dependency_overrides[get_current_user] = lambda: user
    yield
    app.dependency_overrides.pop(get_current_user, None)


def test_normal_http_upload_writes_tv1_caption():
    """Verify POST /files/upload formats and writes TV1 caption."""
    uploaded_captions = []

    async def mock_upload_file_as_document(client, channel_peer, file_path, file_name, mime_type=None, progress_callback=None, caption=None):
        uploaded_captions.append(caption)
        return random.randint(1000000, 9999999)

    fake_client = MagicMock()
    with patch("app.routers.files.get_user_client", AsyncMock(return_value=fake_client)), \
         patch("app.routers.files.get_channel_entity", AsyncMock(return_value="peer")), \
         patch("app.routers.files.upload_file_as_document", side_effect=mock_upload_file_as_document):

        file_bytes = b"Hello TeleVault! Real HTTP single-part test payload."
        file_obj = io.BytesIO(file_bytes)

        resp = client.post(
            "/files/upload",
            files={"file": ("single_document.txt", file_obj, "text/plain")},
        )

        assert resp.status_code == 201, f"Upload failed: {resp.text}"
        data = resp.json()
        assert data["name"] == "single_document.txt"

        assert len(uploaded_captions) == 1, "Expected 1 document upload"
        caption = uploaded_captions[0]
        assert caption is not None
        assert "single_document.txt" in caption
        assert "TV1 " in caption

        # Verify raw JSON has short keys per spec
        raw_json = json.loads(caption.split("\n")[1][4:])
        assert raw_json["v"] == 1
        assert raw_json["p"] == 1
        assert raw_json["n"] == 1
        assert raw_json["s"] == len(file_bytes)
        assert raw_json["S"] == len(file_bytes)
        assert raw_json["nm"] == "single_document.txt"

        # Verify parsed metadata has full field mapping
        meta = parse_caption(caption)
        assert meta is not None
        assert meta["schema_version"] == 1
        assert meta["part_index"] == 1
        assert meta["total_parts"] == 1
        assert meta["part_size"] == len(file_bytes)
        assert meta["total_size"] == len(file_bytes)
        assert meta["file_name"] == "single_document.txt"
        assert len(caption) < 1000, f"Caption exceeded 1000 char budget: {len(caption)}"
        print(f"[PASS] Normal HTTP upload wrote valid TV1 caption (len={len(caption)}): {caption[:60]}...")


def test_chunked_multipart_http_upload_writes_tv1_captions():
    """Verify chunked multi-part upload writes TV1 caption on every part."""
    uploaded_captions = []
    base_msg_id = random.randint(1000000, 8000000)

    async def mock_upload_file_as_document(client, channel_peer, file_path, file_name, mime_type=None, progress_callback=None, caption=None):
        uploaded_captions.append(caption)
        return base_msg_id + len(uploaded_captions)

    fake_client = MagicMock()
    with patch("app.routers.uploads.get_user_client", AsyncMock(return_value=fake_client)), \
         patch("app.routers.uploads.get_channel_entity", AsyncMock(return_value="peer")), \
         patch("app.routers.uploads.upload_file_as_document", side_effect=mock_upload_file_as_document), \
         patch("app.routers.uploads.calculate_parts_count", return_value=3), \
         patch("app.routers.uploads.get_max_part_size", return_value=1024 * 1024):  # 1 MB part size to force 3 parts

        # Total size: 2.5 MB -> 3 parts
        total_size = int(2.5 * 1024 * 1024)
        file_name = "large_multipart_archive.tar.gz"
        test_sha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

        # 1. Init upload
        init_resp = client.post(
            "/uploads/init",
            json={
                "file_name": file_name,
                "total_size": total_size,
                "mime_type": "application/gzip",
                "sha256": test_sha256,
            },
        )
        assert init_resp.status_code == 200, f"Init failed: {init_resp.text}"
        upload_id = init_resp.json()["upload_id"]
        assert init_resp.json()["total_parts"] == 3

        # 2. Upload chunks in 512KB increments
        chunk_size = 512 * 1024
        uploaded_bytes = 0
        part_num = 0
        while uploaded_bytes < total_size:
            this_chunk_len = min(chunk_size, total_size - uploaded_bytes)
            chunk_data = b"X" * this_chunk_len
            chunk_file = io.BytesIO(chunk_data)

            chunk_resp = client.post(
                f"/uploads/{upload_id}/chunk",
                data={"byte_offset": uploaded_bytes, "chunk_index": part_num},
                files={"chunk_data": ("blob", chunk_file, "application/octet-stream")},
            )
            assert chunk_resp.status_code == 200, f"Chunk {part_num} failed: {chunk_resp.text}"
            uploaded_bytes += this_chunk_len
            part_num += 1

        # 3. Complete upload
        complete_resp = client.post(f"/uploads/{upload_id}/complete")
        assert complete_resp.status_code == 200, f"Complete failed: {complete_resp.text}"

        # Assert 3 parts were uploaded to Telegram
        assert len(uploaded_captions) == 3, f"Expected 3 parts, got {len(uploaded_captions)}"

        group_ids = set()
        for idx, cap in enumerate(uploaded_captions):
            assert "TV1 " in cap
            raw_p = json.loads(cap.split("\n")[1][4:])
            assert raw_p["v"] == 1
            assert raw_p["p"] == idx + 1
            assert raw_p["n"] == 3
            assert raw_p["S"] == total_size
            assert raw_p["nm"] == file_name

            meta = parse_caption(cap)
            assert meta is not None
            assert meta["schema_version"] == 1
            assert meta["part_index"] == idx + 1
            assert meta["total_parts"] == 3
            assert meta["total_size"] == total_size
            assert meta["file_name"] == file_name
            group_ids.add(meta["upload_group_id"])
            assert len(cap) < 1000

        # All parts must share the exact same group id
        assert len(group_ids) == 1, "Parts did not share the same upload_group_id!"
        print(f"[PASS] Multi-part chunked upload wrote TV1 captions for all 3 parts sharing group_id={list(group_ids)[0]}")


def test_imported_files_leave_captions_untouched():
    """Verify that importing messages from external channels does not modify their captions."""
    from app.services.import_manager import _get_filename_for_message

    class MockMsg:
        def __init__(self, text):
            self.text = text

    raw_caption = "External channel original caption text - DO NOT OVERWRITE"
    msg = MockMsg(raw_caption)
    fn = _get_filename_for_message(msg, "documents", "application/pdf", use_caption_as_name=True)
    assert fn == raw_caption
    # Caption itself is unchanged on Telegram
    assert msg.text == raw_caption
    print("[PASS] Imported files do not modify external message captions.")


def setup_module():
    user = get_or_create_test_user()
    app.dependency_overrides[get_current_user] = lambda: user


if __name__ == "__main__":
    setup_module()
    test_normal_http_upload_writes_tv1_caption()
    test_chunked_multipart_http_upload_writes_tv1_captions()
    test_imported_files_leave_captions_untouched()
    print("\nALL HTTP UPLOAD PATH TV1 CAPTION TESTS PASSED!")
