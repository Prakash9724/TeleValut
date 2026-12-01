import os
import sys

# Ensure backend directory is in python path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient
from app.main import app
from app.database import init_db, SessionLocal
from app.models.user import User
from app.services.crypto import create_access_token, encrypt_session

init_db()
client = TestClient(app)


def test_root_endpoint():
    response = client.get("/")
    assert response.status_code == 200
    data = response.json()
    assert data["app"] == "TeleVault API"
    assert data["status"] == "online"
    print("[PASS] GET / endpoint verified.")


def test_health_endpoint():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    print("[PASS] GET /health endpoint verified.")


def test_protected_routes_require_jwt():
    response = client.get("/files")
    assert response.status_code == 401
    print("[PASS] GET /files returns 401 without auth token.")

    response = client.post("/files/upload")
    assert response.status_code == 401
    print("[PASS] POST /files/upload returns 401 without auth token.")


def test_authenticated_user_me_and_files():
    db = SessionLocal()
    # Create test user
    test_tg_id = 999888777
    user = db.query(User).filter(User.telegram_user_id == test_tg_id).first()
    if not user:
        user = User(
            telegram_user_id=test_tg_id,
            phone_number="+919999999999",
            first_name="Tester",
            username="tester_user",
            session_encrypted=encrypt_session("dummy_session_string"),
            storage_channel_id=12345678,
            is_premium=False
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    else:
        user.first_name = "Tester"
        db.commit()
        db.refresh(user)

    token = create_access_token(data={"sub": str(user.id), "tg_id": user.telegram_user_id})
    headers = {"Authorization": f"Bearer {token}"}

    # Test /auth/me
    response = client.get("/auth/me", headers=headers)
    assert response.status_code == 200
    me = response.json()
    assert me["telegram_user_id"] == test_tg_id
    assert me["first_name"] == "Tester"
    print("[PASS] GET /auth/me with valid JWT token verified.")

    # Test /files list
    response = client.get("/files", headers=headers)
    assert response.status_code == 200
    files_data = response.json()
    assert "files" in files_data
    assert "total" in files_data
    print("[PASS] GET /files with valid JWT token verified.")

    # Clean up test user
    db.delete(user)
    db.commit()
    db.close()


def test_auth_send_code_validation():
    # Calling send-code when API_ID=0 should cleanly return 500 error asking to configure credentials
    from app.config import get_settings
    settings = get_settings()
    old_id = settings.TELEGRAM_API_ID
    settings.TELEGRAM_API_ID = 0
    try:
        response = client.post("/auth/send-code", json={"phone": "+919999999999"})
        assert response.status_code == 500
        assert "TELEGRAM_API_ID" in response.json()["detail"]
        print("[PASS] POST /auth/send-code correctly detects missing Telegram API credentials.")
    finally:
        settings.TELEGRAM_API_ID = old_id


if __name__ == "__main__":
    test_root_endpoint()
    test_health_endpoint()
    test_protected_routes_require_jwt()
    test_authenticated_user_me_and_files()
    test_auth_send_code_validation()
    print("\nAll API tests passed successfully!")

