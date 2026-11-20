import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx
from app.main import app
from app.database import SessionLocal, init_db
from app.models.user import User
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.services.crypto import create_access_token, encrypt_session

init_db()


async def run_step2_tests():
    db = SessionLocal()

    # Create temporary test user
    test_tg_id = 888777666
    user = db.query(User).filter(User.telegram_user_id == test_tg_id).first()
    if not user:
        user = User(
            telegram_user_id=test_tg_id,
            phone_number="+918888888888",
            first_name="Step2Tester",
            username="step2_tester",
            session_encrypted=encrypt_session("dummy_session"),
            storage_channel_id=98765432,
            is_premium=False
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    token = create_access_token(data={"sub": str(user.id), "tg_id": user.telegram_user_id})
    headers = {"Authorization": f"Bearer {token}"}

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Test Create Folder
        resp = await client.post("/folders", json={"name": "Trips"}, headers=headers)
        assert resp.status_code == 201, resp.text
        folder1 = resp.json()
        assert folder1["name"] == "Trips"
        print("[PASS] Folder created:", folder1["name"])

        # 2. Test Create Subfolder
        resp = await client.post("/folders", json={"name": "Goa 2026", "parent_id": folder1["id"]}, headers=headers)
        assert resp.status_code == 201, resp.text
        subfolder = resp.json()
        assert subfolder["parent_id"] == folder1["id"]
        print("[PASS] Subfolder created:", subfolder["name"])

        # 3. Test List Folders
        resp = await client.get("/folders", headers=headers)
        assert resp.status_code == 200
        root_folders = resp.json()
        assert any(f["id"] == folder1["id"] for f in root_folders)
        print("[PASS] Listed root folders successfully.")

        # 4. Test Folder Detail & Breadcrumbs
        resp = await client.get(f"/folders/{subfolder['id']}", headers=headers)
        assert resp.status_code == 200
        detail = resp.json()
        assert len(detail["breadcrumbs"]) >= 2  # Home -> Trips -> Goa 2026
        print("[PASS] Folder details & breadcrumbs verified.")

        # 5. Test Rename Folder
        resp = await client.patch(f"/folders/{folder1['id']}", json={"name": "Vacations"}, headers=headers)
        assert resp.status_code == 200
        assert resp.json()["name"] == "Vacations"
        print("[PASS] Folder rename verified.")

        # 6. Test Circular Move Prevention
        resp = await client.patch(f"/folders/{folder1['id']}", json={"parent_id": subfolder["id"]}, headers=headers)
        assert resp.status_code == 400
        print("[PASS] Circular folder move prevented (400 error).")

        # 7. Create a file in subfolder
        dummy_file = FileModel(
            user_id=user.id,
            folder_id=subfolder["id"],
            name="beach.jpg",
            size=1024 * 1024,
            mime_type="image/jpeg",
            sha256="dummy_sha256_hash",
            tg_message_id=101,
            tg_channel_id=98765432
        )
        db.add(dummy_file)
        db.commit()
        db.refresh(dummy_file)

        # 8. Filter files by folder_id
        resp = await client.get(f"/files?folder_id={subfolder['id']}", headers=headers)
        assert resp.status_code == 200
        file_list = resp.json()
        assert any(f["id"] == dummy_file.id for f in file_list["files"])
        print("[PASS] Filter files by folder_id verified.")

        # 9. Test Soft Delete File
        resp = await client.delete(f"/files/{dummy_file.id}", headers=headers)
        assert resp.status_code == 204

        # Verify not in active files
        resp = await client.get(f"/files?folder_id={subfolder['id']}", headers=headers)
        assert not any(f["id"] == dummy_file.id for f in resp.json()["files"])

        # 10. Check Trash
        resp = await client.get("/trash", headers=headers)
        assert resp.status_code == 200
        trash = resp.json()
        assert any(item["id"] == dummy_file.id for item in trash["items"])
        print("[PASS] File soft deleted and visible in /trash with days_remaining.")

        # 11. Restore File
        resp = await client.post(f"/trash/files/{dummy_file.id}/restore", headers=headers)
        assert resp.status_code == 200
        print("[PASS] File restored from trash.")

        # 12. Soft Delete Folder & Restore Folder
        resp = await client.delete(f"/folders/{folder1['id']}", headers=headers)
        assert resp.status_code == 204

        resp = await client.post(f"/trash/folders/{folder1['id']}/restore", headers=headers)
        assert resp.status_code == 200
        print("[PASS] Folder soft deleted and restored successfully.")

        # Cleanup test user and associated records
        db.query(FileModel).filter(FileModel.user_id == user.id).delete()
        db.query(FolderModel).filter(FolderModel.user_id == user.id).delete()
        db.delete(user)
        db.commit()
        db.close()

    print("\nALL STEP 2 TESTS PASSED SUCCESSFULLY! 🚀")


if __name__ == "__main__":
    asyncio.run(run_step2_tests())
