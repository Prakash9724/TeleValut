import os
import shutil
import sys
import tempfile
import uuid
import zipfile

from fastapi.testclient import TestClient
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, init_db
from app.dependencies import _user_cache
from app.main import app
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.services.crypto import create_access_token, encrypt_session
from app.services.disk_cache import disk_cache
from app.services.viewer_helpers import extract_exif_details, parse_http_range, srt_to_vtt

init_db()
client = TestClient(app)


def test_http_range_parser_and_srt_converter():
    assert parse_http_range("bytes=0-9", 100) == (0, 9, False)
    assert parse_http_range("bytes=50-", 100) == (50, 99, False)
    assert parse_http_range("bytes=-15", 100) == (85, 99, False)
    assert parse_http_range("bytes=100-", 100) == (None, None, True)
    assert parse_http_range(None, 100) == (None, None, False)

    srt = "1\n00:00:01,250 --> 00:00:03,750\nHello TeleVault\n"
    vtt = srt_to_vtt(srt)
    assert vtt.startswith("WEBVTT")
    assert "00:00:01.250 --> 00:00:03.750" in vtt


def test_range_streaming_subtitles_archive_media_info_and_office():
    db = SessionLocal()
    tg_id = 66655544433
    user = db.query(User).filter(User.telegram_user_id == tg_id).first()
    if user:
        db.query(FileModel).filter(FileModel.user_id == user.id).delete()
        db.query(FolderModel).filter(FolderModel.user_id == user.id).delete()
        db.commit()
    else:
        user = User(
            telegram_user_id=tg_id,
            phone_number="+919666555444",
            first_name="ViewerTester",
            username="viewer_tester",
            session_encrypted=encrypt_session("dummy_viewer_session"),
            storage_channel_id=666555444,
            is_premium=False,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    uid = user.id
    headers = {"Authorization": f"Bearer {create_access_token({'sub': str(uid), 'tg_id': tg_id})}"}

    folder_id = str(uuid.uuid4())
    vid_id = str(uuid.uuid4())
    sub_id = str(uuid.uuid4())
    zip_id = str(uuid.uuid4())
    photo_id = str(uuid.uuid4())
    docx_id = str(uuid.uuid4())

    tmp_dir = tempfile.mkdtemp(prefix="tv_view_test_")
    try:
        # Prepare real cached video payload, srt, zip, and JPEG image
        vid_src = os.path.join(tmp_dir, "movie.mp4")
        with open(vid_src, "wb") as f:
            f.write(b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ")
        disk_cache.put(vid_id, vid_src)

        srt_src = os.path.join(tmp_dir, "movie.en.srt")
        with open(srt_src, "w", encoding="utf-8") as f:
            f.write("1\n00:00:02,000 --> 00:00:04,500\nSample cue line\n")
        disk_cache.put(sub_id, srt_src)

        zip_src = os.path.join(tmp_dir, "bundle.zip")
        with zipfile.ZipFile(zip_src, "w") as zf:
            zf.writestr("docs/hello.txt", "hello world")
            zf.writestr("data/numbers.csv", "a,b\n1,2\n")
        disk_cache.put(zip_id, zip_src)

        jpg_src = os.path.join(tmp_dir, "cam.jpg")
        img = Image.new("RGB", (64, 48), color=(40, 120, 200))
        exif = img.getexif()
        exif[271] = "OnePlus"
        exif[272] = "CPH2581"
        img.save(jpg_src, exif=exif)
        disk_cache.put(photo_id, jpg_src)

        db.add(FolderModel(id=folder_id, user_id=uid, name="MediaRoom"))
        db.add_all([
            FileModel(
                id=vid_id,
                user_id=uid,
                folder_id=folder_id,
                name="movie.mp4",
                size=36,
                mime_type="video/mp4",
                category="video",
                subtype="video",
                tg_channel_id=666555444,
                tg_message_id=70001,
            ),
            FileModel(
                id=sub_id,
                user_id=uid,
                folder_id=folder_id,
                name="movie.en.srt",
                size=os.path.getsize(srt_src),
                mime_type="application/x-subrip",
                category="document",
                subtype="text",
                tg_channel_id=666555444,
                tg_message_id=70002,
            ),
            FileModel(
                id=zip_id,
                user_id=uid,
                folder_id=folder_id,
                name="bundle.zip",
                size=os.path.getsize(zip_src),
                mime_type="application/zip",
                category="archive",
                subtype="archive",
                tg_channel_id=666555444,
                tg_message_id=70003,
            ),
            FileModel(
                id=photo_id,
                user_id=uid,
                folder_id=folder_id,
                name="cam.jpg",
                size=os.path.getsize(jpg_src),
                mime_type="image/jpeg",
                category="photo",
                subtype="photo",
                width=64,
                height=48,
                tg_channel_id=666555444,
                tg_message_id=70004,
            ),
            FileModel(
                id=docx_id,
                user_id=uid,
                folder_id=folder_id,
                name="spec.docx",
                size=1024,
                mime_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                category="document",
                subtype="word",
                tg_channel_id=666555444,
                tg_message_id=70005,
            ),
        ])
        db.commit()
        db.close()

        # 1. Range 206 Partial Content on /stream & /download + 416 guard
        r1 = client.get(f"/api/files/{vid_id}/stream", headers={**headers, "Range": "bytes=0-9"})
        assert r1.status_code == 206
        assert r1.content == b"0123456789"
        assert r1.headers["Content-Range"] == "bytes 0-9/36"

        r_suffix = client.get(f"/api/files/{vid_id}/download", headers={**headers, "Range": "bytes=-6"})
        assert r_suffix.status_code == 206
        assert r_suffix.content == b"UVWXYZ"

        r_416 = client.get(f"/api/files/{vid_id}/stream", headers={**headers, "Range": "bytes=999-"})
        assert r_416.status_code == 416

        # 2. Subtitles discovery & SRT->VTT conversion
        r_subs = client.get(f"/api/files/{vid_id}/subtitles", headers=headers)
        assert r_subs.status_code == 200
        tracks = r_subs.json()["tracks"]
        assert len(tracks) == 1
        assert tracks[0]["name"] == "movie.en.srt"
        assert tracks[0]["matched_name"] is True

        r_vtt = client.get(f"/api/files/{sub_id}/subtitle-vtt", headers=headers)
        assert r_vtt.status_code == 200
        assert "WEBVTT" in r_vtt.text
        assert "00:00:02.000 --> 00:00:04.500" in r_vtt.text

        # 3. ZIP Archive central directory read-only listing
        r_zip = client.get(f"/api/files/{zip_id}/archive-contents", headers=headers)
        assert r_zip.status_code == 200
        zip_data = r_zip.json()
        assert zip_data["total_entries"] == 2
        assert {e["name"] for e in zip_data["entries"]} == {"docs/hello.txt", "data/numbers.csv"}

        # 4. EXIF extraction & media-info endpoint
        exif_direct = extract_exif_details(jpg_src)
        assert "OnePlus CPH2581" in exif_direct["camera"]
        r_info = client.get(f"/api/files/{photo_id}/media-info", headers=headers)
        assert r_info.status_code == 200
        info = r_info.json()
        assert info["folder_path"] == "My Drive / MediaRoom"
        assert "OnePlus CPH2581" in info["camera"]

        # 5. Office preview clean status when disabled
        r_off = client.get(f"/api/files/{docx_id}/office-preview", headers=headers)
        assert r_off.status_code == 200
        assert r_off.json()["available"] is False

    finally:
        for key in (vid_id, sub_id, zip_id, photo_id):
            p = disk_cache.index.pop(key, {}).get("path")
            if p and os.path.exists(p):
                os.remove(p)
        disk_cache._save_index()
        shutil.rmtree(tmp_dir, ignore_errors=True)
        with SessionLocal() as clean_db:
            clean_db.query(FileModel).filter(FileModel.user_id == uid).delete()
            clean_db.query(FolderModel).filter(FolderModel.user_id == uid).delete()
            clean_db.query(User).filter(User.id == uid).delete()
            clean_db.commit()
        _user_cache.pop(uid, None)
