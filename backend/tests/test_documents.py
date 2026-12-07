from datetime import datetime, timedelta, timezone
import os
import shutil
import sys
import tempfile
import uuid

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import SessionLocal, init_db
from app.dependencies import _user_cache
from app.main import app
from app.models.file import File as FileModel
from app.models.file_part import FilePart
from app.models.folder import Folder as FolderModel
from app.models.share_link import ShareLink
from app.models.user import User
from app.services.crypto import create_access_token, encrypt_session
from app.services.thumbnail_generator import DERIVED_ROOT, generate_thumbnails, get_thumbnail_path

init_db()
client = TestClient(app)


def _create_doc_test_user():
    db = SessionLocal()
    tg_id = 77766655544
    user = db.query(User).filter(User.telegram_user_id == tg_id).first()
    if user:
        db.query(ShareLink).filter(ShareLink.user_id == user.id).delete()
        db.query(FileModel).filter(FileModel.user_id == user.id).delete()
        db.query(FolderModel).filter(FolderModel.user_id == user.id).delete()
        db.commit()
    else:
        user = User(
            telegram_user_id=tg_id,
            phone_number="+919777666555",
            first_name="DocTester",
            username="doc_tester",
            session_encrypted=encrypt_session("dummy_doc_session"),
            storage_channel_id=777666555,
            is_premium=False,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    uid = user.id
    token = create_access_token({"sub": str(uid), "tg_id": tg_id})
    db.close()
    _user_cache.pop(uid, None)
    return uid, {"Authorization": f"Bearer {token}"}


def test_documents_filters_sorting_facets_and_pagination():
    user_id, headers = _create_doc_test_user()
    now = datetime.now(timezone.utc)

    db = SessionLocal()
    try:
        work_folder_id = str(uuid.uuid4())
        locked_folder_id = str(uuid.uuid4())
        db.add_all([
            FolderModel(id=work_folder_id, user_id=user_id, name="Work"),
            FolderModel(id=locked_folder_id, user_id=user_id, name="Secret", is_locked=True),
        ])

        doc_specs = [
            # (name, mime, cat, sub, size, fav, folder, offset_days, deleted, locked)
            ("alpha_contract.pdf", "application/pdf", "document", "pdf", 5000, True, work_folder_id, 1, None, False),
            ("beta_proposal.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document", "word", 2000, False, None, 2, None, False),
            ("budget.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "document", "excel", 9000, True, work_folder_id, 3, None, False),
            ("deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "document", "powerpoint", 12000, False, None, 4, None, False),
            ("readme.txt", "text/plain", "document", "text", 300, False, None, 5, None, False),
            ("main.py", "text/x-python", "document", "code", 1200, False, None, 6, None, False),
            ("novel.epub", "application/epub+zip", "document", "ebook", 40000, False, None, 7, None, False),
            ("backup.zip", "application/zip", "archive", "archive", 80000, False, None, 8, None, False),
            ("podcast.mp3", "audio/mpeg", "audio", "audio", 25000, False, None, 9, None, False),
            ("firmware.bin", "application/octet-stream", "other", "other", 1500, False, None, 10, None, False),
            # Must NEVER appear in /documents:
            ("holiday.jpg", "image/jpeg", "photo", "photo", 3000, False, None, 1, None, False),
            ("movie.mp4", "video/mp4", "video", "video", 50000, False, None, 1, None, False),
            ("trashed.pdf", "application/pdf", "document", "pdf", 1000, False, None, 1, now, False),
            ("locked_secret.pdf", "application/pdf", "document", "pdf", 1000, False, locked_folder_id, 1, None, True),
        ]

        created = {}
        for idx, (name, mime, cat, sub, size, fav, fid, days, deleted_at, is_locked) in enumerate(doc_specs):
            file_id = str(uuid.uuid4())
            created[name] = file_id
            ts = now - timedelta(days=days)
            db.add(
                FileModel(
                    id=file_id,
                    user_id=user_id,
                    folder_id=fid,
                    name=name,
                    size=size,
                    mime_type=mime,
                    category=cat,
                    subtype=sub,
                    tg_channel_id=777666555,
                    tg_message_id=80000 + idx,
                    is_favorite=fav,
                    created_at=ts,
                    updated_at=ts,
                    deleted_at=deleted_at,
                    is_locked=is_locked,
                )
            )

        # Add 2 FileParts to alpha_contract.pdf and a ShareLink to verify enrichment
        db.add_all([
            FilePart(id=str(uuid.uuid4()), file_id=created["alpha_contract.pdf"], part_index=0, part_size=2500, tg_message_id=81001),
            FilePart(id=str(uuid.uuid4()), file_id=created["alpha_contract.pdf"], part_index=1, part_size=2500, tg_message_id=81002),
            ShareLink(id=str(uuid.uuid4()), token=f"doc_share_{uuid.uuid4().hex[:8]}", file_id=created["alpha_contract.pdf"], user_id=user_id, allow_download=True),
        ])
        db.commit()
    finally:
        db.close()

    try:
        # 1. All non-media only (10 files; never photo, video, trashed, locked)
        res_all = client.get("/api/documents", headers=headers)
        assert res_all.status_code == 200
        payload = res_all.json()
        assert payload["total"] == 10
        returned_names = {f["name"] for f in payload["files"]}
        assert returned_names == {
            "alpha_contract.pdf",
            "beta_proposal.docx",
            "budget.xlsx",
            "deck.pptx",
            "readme.txt",
            "main.py",
            "novel.epub",
            "backup.zip",
            "podcast.mp3",
            "firmware.bin",
        }
        assert payload["subtype_counts"] == {
            "all": 10,
            "pdf": 1,
            "word": 1,
            "excel": 1,
            "powerpoint": 1,
            "text": 1,
            "code": 1,
            "text_code": 2,
            "ebook": 1,
            "archive": 1,
            "audio": 1,
            "other": 1,
        }

        # Verify enrichment fields on alpha_contract.pdf
        alpha = next(f for f in payload["files"] if f["name"] == "alpha_contract.pdf")
        assert alpha["folder_path"] == "My Drive / Work"
        assert alpha["is_shared"] is True
        assert alpha["parts_count"] == 2

        # 2. Subtype filters & counts endpoint agreement
        res_counts = client.get("/api/documents/counts", headers=headers)
        assert res_counts.status_code == 200
        assert res_counts.json()["counts"] == payload["subtype_counts"]

        for sub_param, expected in [
            ("pdf", {"alpha_contract.pdf"}),
            ("word", {"beta_proposal.docx"}),
            ("excel", {"budget.xlsx"}),
            ("powerpoint", {"deck.pptx"}),
            ("text_code", {"readme.txt", "main.py"}),
            ("ebook", {"novel.epub"}),
            ("archive", {"backup.zip"}),
            ("audio", {"podcast.mp3"}),
            ("other", {"firmware.bin"}),
        ]:
            r = client.get(f"/api/documents?subtype={sub_param}", headers=headers)
            assert r.status_code == 200
            assert {f["name"] for f in r.json()["files"]} == expected

        # 3. Search + Size + Folder + Favourites filters
        r_search = client.get("/api/documents?q=contract", headers=headers)
        assert [f["name"] for f in r_search.json()["files"]] == ["alpha_contract.pdf"]

        r_fav = client.get("/api/documents?favourites=true", headers=headers)
        assert {f["name"] for f in r_fav.json()["files"]} == {"alpha_contract.pdf", "budget.xlsx"}

        r_size = client.get("/api/documents?min_size=20000&max_size=50000", headers=headers)
        assert {f["name"] for f in r_size.json()["files"]} == {"novel.epub", "podcast.mp3"}

        r_folder = client.get(f"/api/documents?folder_id={work_folder_id}", headers=headers)
        assert {f["name"] for f in r_folder.json()["files"]} == {"alpha_contract.pdf", "budget.xlsx"}

        # 4. Sorting (size desc, name asc)
        r_size_desc = client.get("/api/documents?sort=size&order=desc", headers=headers)
        sizes = [f["size"] for f in r_size_desc.json()["files"]]
        assert sizes == sorted(sizes, reverse=True)

        r_name_asc = client.get("/api/documents?sort=name&order=asc", headers=headers)
        names_sorted = [f["name"] for f in r_name_asc.json()["files"]]
        assert names_sorted == sorted(names_sorted, key=str.lower)

        # 5. Cursor pagination covers all 10 files seamlessly without duplicates
        seen_ids = []
        cursor = None
        for _ in range(5):
            qs = f"/api/documents?limit=2&sort=size&order=asc" + (f"&cursor={cursor}" if cursor else "")
            page = client.get(qs, headers=headers).json()
            seen_ids.extend([f["id"] for f in page["files"]])
            if not page["has_more"]:
                break
            cursor = page["next_cursor"]
        assert len(seen_ids) == 10
        assert len(set(seen_ids)) == 10

    finally:
        db = SessionLocal()
        db.query(ShareLink).filter(ShareLink.user_id == user_id).delete()
        db.query(FileModel).filter(FileModel.user_id == user_id).delete()
        db.query(FolderModel).filter(FolderModel.user_id == user_id).delete()
        db.query(User).filter(User.id == user_id).delete()
        db.commit()
        db.close()
        _user_cache.pop(user_id, None)


def test_pdf_first_page_thumbnail_generation():
    import pymupdf

    temp_dir = tempfile.mkdtemp(prefix="tv_pdf_test_")
    file_id = f"pdf-thumb-test-{uuid.uuid4().hex[:8]}"
    pdf_path = os.path.join(temp_dir, "sample.pdf")

    try:
        doc = pymupdf.open()
        page = doc.new_page(width=400, height=560)
        page.insert_text((48, 80), "TeleVault PDF Page 1", fontsize=22)
        doc.save(pdf_path)
        doc.close()

        meta = generate_thumbnails(pdf_path, file_id, mime_type="application/pdf")
        assert meta["has_thumbnail"] is True
        assert meta["thumbnail_status"] == "ready"
        assert meta["width"] > 0 and meta["height"] > 0
        assert meta["tiny_data_uri"].startswith("data:image/webp;base64,")

        for sz in ("tiny", "sm", "md", "preview"):
            thumb_file = get_thumbnail_path(file_id, sz)
            assert thumb_file is not None and os.path.exists(thumb_file)
            assert os.path.getsize(thumb_file) > 0
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
        shutil.rmtree(os.path.join(DERIVED_ROOT, file_id), ignore_errors=True)
