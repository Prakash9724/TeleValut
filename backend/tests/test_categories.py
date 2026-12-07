import asyncio
import os
import sys
import uuid

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, init_db
from app.dependencies import _user_cache
from app.main import app
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.services.category_backfill import compute_backfill_dry_run, run_category_backfill
from app.services.classifier import CATEGORIES, classify
from app.services.crypto import create_access_token, encrypt_session

init_db()
client = TestClient(app)


class _DummyVideoAttr:
    def __init__(self, round_message: bool = False, duration: float = 12.0, w: int = 1280, h: int = 720):
        self.round_message = round_message
        self.duration = duration
        self.w = w
        self.h = h


_DummyVideoAttr.__name__ = "DocumentAttributeVideo"


class _DummyAudioAttr:
    def __init__(self, voice: bool = False, duration: float = 5.0):
        self.voice = voice
        self.duration = duration


_DummyAudioAttr.__name__ = "DocumentAttributeAudio"


# 64 canonical classifier test cases covering MIME, extension fallbacks,
# Telegram attributes, subtypes, ambiguities (.ts), and magic bytes.
CLASSIFIER_CASES = [
    # --- Photos & Subtypes ---
    ("image/jpeg", "IMG_001.jpg", None, None, ("photo", "photo")),
    ("image/jpeg", "IMG_002.JPEG", None, None, ("photo", "photo")),
    ("image/png", "screenshot.png", None, None, ("photo", "photo")),
    ("image/webp", "sticker_pack.webp", None, None, ("photo", "photo")),
    ("image/heic", "IMG_101.heic", None, None, ("photo", "photo")),
    ("image/heif", "IMG_102.heif", None, None, ("photo", "photo")),
    ("image/avif", "hero.avif", None, None, ("photo", "photo")),
    ("image/bmp", "scan.bmp", None, None, ("photo", "photo")),
    ("image/tiff", "print.tiff", None, None, ("photo", "photo")),
    ("image/tiff", "print.tif", None, None, ("photo", "photo")),
    ("image/gif", "reaction.gif", None, None, ("photo", "gif")),
    ("application/octet-stream", "meme.GIF", None, None, ("photo", "gif")),
    (None, "IMG_RAW.DNG", None, None, ("photo", "raw")),
    ("image/x-canon-cr2", "DSC_01.cr2", None, None, ("photo", "raw")),
    ("application/octet-stream", "NIKON_01.nef", None, None, ("photo", "raw")),
    ("image/x-sony-arw", "SONY_01.arw", None, None, ("photo", "raw")),
    ("image/svg+xml", "logo.svg", None, None, ("photo", "vector")),
    ("application/octet-stream", "diagram.svg", None, None, ("photo", "vector")),
    # --- Videos & Subtypes & Tricky Octet-Stream ---
    ("video/mp4", "holiday.mp4", None, None, ("video", "video")),
    ("video/quicktime", "clip.mov", None, None, ("video", "video")),
    ("video/x-matroska", "movie.mkv", None, None, ("video", "video")),
    ("video/webm", "recording.webm", None, None, ("video", "video")),
    ("video/x-msvideo", "old.avi", None, None, ("video", "video")),
    ("video/3gpp", "mobile.3gp", None, None, ("video", "video")),
    ("video/x-m4v", "apple.m4v", None, None, ("video", "video")),
    ("video/mpeg", "tv.mpeg", None, None, ("video", "video")),
    ("video/mp2t", "stream.ts", None, None, ("video", "video")),
    ("application/octet-stream", "telegram_vid.mp4", None, None, ("video", "video")),
    (None, "no_mime_video.mov", None, None, ("video", "video")),
    ("video/mp4", "Screen_Recording_20261205.mp4", None, None, ("video", "screen_recording")),
    ("video/quicktime", "RPReplay_Final1234.mov", None, None, ("video", "screen_recording")),
    ("video/webm", "Screencast from 2026-01-01.webm", None, None, ("video", "screen_recording")),
    # --- Telegram Attribute Overrides ---
    ("application/octet-stream", "unknown.bin", {"is_video": True, "round_message": False}, None, ("video", "video")),
    ("application/octet-stream", "round_clip", {"is_video": True, "round_message": True}, None, ("video", "video_note")),
    ("application/octet-stream", "blob", [_DummyVideoAttr(round_message=False)], None, ("video", "video")),
    ("application/octet-stream", "telesquare.mp4", [_DummyVideoAttr(round_message=True)], None, ("video", "video_note")),
    ("application/octet-stream", "voice_msg", [_DummyAudioAttr(voice=True)], None, ("audio", "voice_note")),
    ("application/octet-stream", "track_attr", [_DummyAudioAttr(voice=False)], None, ("audio", "audio")),
    # --- Audio ---
    ("audio/mpeg", "song.mp3", None, None, ("audio", "audio")),
    ("audio/mp4", "podcast.m4a", None, None, ("audio", "audio")),
    ("audio/aac", "track.aac", None, None, ("audio", "audio")),
    ("audio/wav", "sample.wav", None, None, ("audio", "audio")),
    ("audio/flac", "lossless.flac", None, None, ("audio", "audio")),
    ("audio/ogg", "voice.ogg", None, None, ("audio", "voice_note")),
    ("audio/ogg", "music.ogg", None, None, ("audio", "audio")),
    ("audio/opus", "clip.opus", None, None, ("audio", "audio")),
    ("application/octet-stream", "voice.opus", None, None, ("audio", "audio")),
    # --- Documents & Subtypes ---
    ("application/pdf", "invoice.pdf", None, None, ("document", "pdf")),
    ("application/octet-stream", "manual.pdf", None, None, ("document", "pdf")),
    ("application/msword", "letter.doc", None, None, ("document", "word")),
    ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "thesis.docx", None, None, ("document", "word")),
    (None, "notes.odt", None, None, ("document", "word")),
    ("application/rtf", "memo.rtf", None, None, ("document", "word")),
    ("application/vnd.ms-excel", "ledger.xls", None, None, ("document", "excel")),
    ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "budget.xlsx", None, None, ("document", "excel")),
    ("text/csv", "export.csv", None, None, ("document", "excel")),
    ("application/vnd.openxmlformats-officedocument.presentationml.presentation", "deck.pptx", None, None, ("document", "powerpoint")),
    ("text/plain", "readme.txt", None, None, ("document", "text")),
    ("text/markdown", "CHANGELOG.md", None, None, ("document", "text")),
    ("text/html", "index.html", None, None, ("document", "text")),
    ("application/epub+zip", "book.epub", None, None, ("document", "ebook")),
    ("application/json", "config.json", None, None, ("document", "code")),
    ("application/xml", "manifest.xml", None, None, ("document", "code")),
    ("text/x-python", "app.py", None, None, ("document", "code")),
    ("text/typescript", "components/App.ts", None, None, ("document", "code")),
    # --- Archives & APK ---
    ("application/zip", "backup.zip", None, None, ("archive", "archive")),
    ("application/vnd.rar", "bundle.rar", None, None, ("archive", "archive")),
    ("application/x-7z-compressed", "archive.7z", None, None, ("archive", "archive")),
    ("application/gzip", "logs.tar.gz", None, None, ("archive", "archive")),
    ("application/vnd.android.package-archive", "televault.apk", None, None, ("archive", "apk")),
    ("application/octet-stream", "release.apk", None, None, ("archive", "apk")),
    # --- Magic-byte sniffs without MIME or extension ---
    (None, "no_ext_jpg", None, b"\xff\xd8\xff\xe0\x00\x10JFIF", ("photo", "photo")),
    (None, "no_ext_png", None, b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", ("photo", "photo")),
    (None, "no_ext_gif", None, b"GIF89a\x01\x00\x01\x00", ("photo", "gif")),
    (None, "no_ext_pdf", None, b"%PDF-1.7\n%", ("document", "pdf")),
    ("application/octet-stream", "no_ext_mp4", None, b"\x00\x00\x00\x18ftypisom\x00\x00", ("video", "video")),
    # --- True Other fallback ---
    ("application/octet-stream", "firmware.bin", None, None, ("other", "other")),
    (None, "unknownfile", None, b"\x00\x01\x02\x03random", ("other", "other")),
]


@pytest.mark.parametrize("mime,filename,attrs,magic,expected", CLASSIFIER_CASES)
def test_canonical_classifier_matrix(mime, filename, attrs, magic, expected):
    assert len(CLASSIFIER_CASES) >= 60
    result = classify(mime=mime, filename=filename, telegram_attributes=attrs, magic_bytes=magic)
    assert result == expected
    assert result[0] in CATEGORIES


def _create_isolated_user():
    db = SessionLocal()
    tg_id = 88877766655
    user = db.query(User).filter(User.telegram_user_id == tg_id).first()
    if user:
        db.query(FileModel).filter(FileModel.user_id == user.id).delete()
        db.query(FolderModel).filter(FolderModel.user_id == user.id).delete()
        db.commit()
    else:
        user = User(
            telegram_user_id=tg_id,
            phone_number="+919876543210",
            first_name="CatTester",
            username="cat_tester",
            session_encrypted=encrypt_session("dummy_session"),
            storage_channel_id=987654321,
            is_premium=False,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    token = create_access_token({"sub": str(user.id), "tg_id": tg_id})
    db.close()
    return user.id, {"Authorization": f"Bearer {token}"}


def test_server_side_category_filtering_counts_and_backfill():
    user_id, headers = _create_isolated_user()
    db = SessionLocal()
    try:
        folder_id = str(uuid.uuid4())
        folder = FolderModel(id=folder_id, user_id=user_id, name="Mixed")
        db.add(folder)

        samples = [
            # Canonical photos
            ("img1.jpg", "image/jpeg", "photo", "photo", True, None, None),
            ("anim.gif", "image/gif", "photo", "gif", False, None, None),
            ("shot.dng", "application/octet-stream", "photo", "raw", False, None, None),
            # Canonical videos (including octet-stream video & video note)
            ("clip.mp4", "application/octet-stream", "video", "video", True, None, 42.0),
            ("circle.mp4", "video/mp4", "video", "video_note", False, None, 15.0),
            # Other non-media categories that MUST NEVER leak into /photos
            ("voice.mp3", "audio/mpeg", "audio", "audio", False, None, 8.0),
            ("spec.pdf", "application/pdf", "document", "pdf", False, None, None),
            ("app.apk", "application/octet-stream", "archive", "apk", False, None, None),
            ("blob.bin", "application/octet-stream", "other", "other", False, None, None),
        ]
        created_ids = {}
        for idx, (name, mime, cat, sub, fav, deleted_at, dur) in enumerate(samples):
            fid = str(uuid.uuid4())
            created_ids[name] = fid
            db.add(
                FileModel(
                    id=fid,
                    user_id=user_id,
                    folder_id=folder.id,
                    name=name,
                    size=1024 * (idx + 1),
                    mime_type=mime,
                    category=cat,
                    subtype=sub,
                    tg_message_id=90000 + idx,
                    tg_channel_id=987654321,
                    is_favorite=fav,
                    duration_seconds=dur,
                    deleted_at=deleted_at,
                )
            )
        db.commit()
    finally:
        db.close()

    # 1. GET /api/photos?category=photo -> strictly photos ONLY
    res_photo = client.get("/api/photos?category=photo", headers=headers)
    assert res_photo.status_code == 200
    photo_items = res_photo.json()["files"]
    assert {f["name"] for f in photo_items} == {"img1.jpg", "anim.gif", "shot.dng"}
    assert all(f["category"] == "photo" for f in photo_items)

    # 2. Legacy singular media_type=photo works identically
    res_legacy_photo = client.get("/api/photos?media_type=photo", headers=headers)
    assert res_legacy_photo.status_code == 200
    assert {f["name"] for f in res_legacy_photo.json()["files"]} == {"img1.jpg", "anim.gif", "shot.dng"}

    # 3. GET /api/photos?category=video -> strictly videos ONLY
    res_video = client.get("/api/photos?category=video", headers=headers)
    assert res_video.status_code == 200
    video_items = res_video.json()["files"]
    assert {f["name"] for f in video_items} == {"clip.mp4", "circle.mp4"}
    assert all(f["category"] == "video" for f in video_items)

    # 4. GET /api/photos?category=all -> photo + video ONLY (no audio, doc, archive, other)
    res_all_media = client.get("/api/photos?category=all", headers=headers)
    assert res_all_media.status_code == 200
    assert {f["name"] for f in res_all_media.json()["files"]} == {
        "img1.jpg",
        "anim.gif",
        "shot.dng",
        "clip.mp4",
        "circle.mp4",
    }

    # 5. Server-side Favorites filter inside /photos
    res_fav = client.get("/api/photos?favorites=true", headers=headers)
    assert res_fav.status_code == 200
    assert {f["name"] for f in res_fav.json()["files"]} == {"img1.jpg", "clip.mp4"}

    # 6. /api/files/category-counts agrees 100% with /api/files?category=<cat> and /api/photos
    res_counts = client.get(f"/api/files/category-counts?folder_id={folder_id}", headers=headers)
    assert res_counts.status_code == 200
    counts_payload = res_counts.json()
    assert counts_payload["counts"] == {
        "photo": 3,
        "video": 2,
        "audio": 1,
        "document": 1,
        "archive": 1,
        "other": 1,
    }
    assert counts_payload["media_total"] == 5
    assert counts_payload["total"] == 9

    for cat_key, expected_count in counts_payload["counts"].items():
        res_list = client.get(f"/api/files?folder_id={folder_id}&category={cat_key}", headers=headers)
        assert res_list.status_code == 200
        listed = res_list.json()["files"]
        assert len(listed) == expected_count
        assert all(item["category"] == cat_key for item in listed)

    # 7. Subtype & Search filters
    res_sub = client.get(f"/api/files?folder_id={folder_id}&subtype=apk", headers=headers)
    assert res_sub.status_code == 200
    assert [f["name"] for f in res_sub.json()["files"]] == ["app.apk"]

    res_search = client.get("/api/search?category=document", headers=headers)
    assert res_search.status_code == 200
    assert [f["name"] for f in res_search.json()["files"]] == ["spec.pdf"]

    # 8. Dry-run + Resumable Backfill repairs stale classification
    db = SessionLocal()
    try:
        clip = db.query(FileModel).filter(FileModel.id == created_ids["clip.mp4"]).first()
        clip.category = "other"
        clip.subtype = "other"
        db.commit()
    finally:
        db.close()

    dry = compute_backfill_dry_run(user_id)
    assert dry["changes_needed"] >= 1
    assert "other -> video" in dry["transitions"]

    backfill_res = asyncio.run(run_category_backfill(user_id, batch_size=2))
    assert backfill_res["status"] == "completed"
    assert backfill_res["updated"] >= 1

    db = SessionLocal()
    try:
        repaired = db.query(FileModel).filter(FileModel.id == created_ids["clip.mp4"]).first()
        assert repaired.category == "video"
        assert repaired.subtype == "video"
        # Clean up isolated test rows and invalidate auth user cache so reused IDs aren't stale
        db.query(FileModel).filter(FileModel.user_id == user_id).delete()
        db.query(FolderModel).filter(FolderModel.user_id == user_id).delete()
        db.query(User).filter(User.id == user_id).delete()
        db.commit()
        _user_cache.pop(user_id, None)
    finally:
        db.close()
