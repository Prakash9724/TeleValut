# TeleVault Backend — Step 1: Skeleton

Personal Cloud Storage web app backend that uses a Telegram private channel as its storage layer.

## Features in Step 1 & Step 2
- **Telegram Authentication**: Phone OTP (`/auth/send-code`, `/auth/verify-code`) and Two-Factor Authentication (`/auth/verify-2fa`).
- **Encrypted Session Storage**: Telegram string session is encrypted using Fernet (AES-128-CBC + HMAC-SHA256) before saving to SQLite database.
- **Dedicated Storage Channel**: Supports dedicated private channel (e.g. `"prakash"` or `"TeleVault Storage"`).
- **Original Quality Uploads**: Files uploaded using Telethon with `force_document=True` to prevent Telegram media compression.
- **Folders CRUD**: Create, list, nested tree view, breadcrumbs, rename, move (with circular dependency prevention), and recursive soft deletion.
- **File Organization**: `POST /files/upload` with optional `folder_id` and `GET /files?folder_id=`.
- **Trash & 30-Day Retention**: Soft deletion (`deleted_at`), `GET /trash` with `days_remaining` calculation, single-item or recursive folder restore, permanent purge, and `DELETE /trash/empty`.
- **Full Database Schema**: `users`, `folders`, `files`, `file_parts`, `upload_jobs`, `share_links`, `devices`.
- **Alembic Migrations**: Managed schema versioning (`alembic upgrade head`).

---

## Quick Start

### 1. Requirements
- Python 3.10+ (tested on Python 3.13)
- Telegram `API_ID` and `API_HASH` from [https://my.telegram.org](https://my.telegram.org)

### 2. Install Dependencies
```bash
cd backend
python -m venv venv
# Windows:
venv\Scripts\activate
# Linux/Mac:
# source venv/bin/activate

pip install -r requirements.txt
```

### 3. Configure `.env`
Copy `.env.example` to `.env`:
```bash
copy .env.example .env
```
Open `.env` and fill in:
```ini
TELEGRAM_API_ID=12345678
TELEGRAM_API_HASH=abcdef0123456789abcdef0123456789
SECRET_KEY=generate_a_secure_random_string_here
```

### 4. Run the Backend
```bash
python run.py
```
Or with uvicorn directly:
```bash
uvicorn app.main:app --reload --port 8000
```
Open API documentation at: **[http://localhost:8000/docs](http://localhost:8000/docs)**

---

## API Testing Flow

### Step A: Send OTP to Phone
```bash
curl -X POST "http://localhost:8000/auth/send-code" \
  -H "Content-Type: application/json" \
  -d '{"phone": "+91XXXXXXXXXX"}'
```
Response:
```json
{
  "phone": "+91XXXXXXXXXX",
  "phone_code_hash": "abc123hash",
  "message": "Login verification code sent to your Telegram account / SMS."
}
```

### Step B: Verify OTP Code
```bash
curl -X POST "http://localhost:8000/auth/verify-code" \
  -H "Content-Type: application/json" \
  -d '{"phone": "+91XXXXXXXXXX", "code": "12345"}'
```
- If 2FA password is required on your Telegram account:
  ```json
  {"needs_2fa": true, "message": "2-step verification password is required."}
  ```
  Then submit 2FA:
  ```bash
  curl -X POST "http://localhost:8000/auth/verify-2fa" \
    -H "Content-Type: application/json" \
    -d '{"phone": "+91XXXXXXXXXX", "password": "your_2fa_password"}'
  ```
- If login is successful:
  ```json
  {
    "access_token": "eyJhbGciOi...",
    "token_type": "bearer",
    "needs_2fa": false,
    "user": {
      "id": 1,
      "telegram_user_id": 987654321,
      "storage_channel_id": 1987654321
    }
  }
  ```

### Step C: Upload a File
```bash
curl -X POST "http://localhost:8000/files/upload" \
  -H "Authorization: Bearer <YOUR_ACCESS_TOKEN>" \
  -F "file=@test_document.pdf"
```

### Step D: Download a File (Streaming)
```bash
curl -X GET "http://localhost:8000/files/<FILE_ID>/download" \
  -H "Authorization: Bearer <YOUR_ACCESS_TOKEN>" \
  --output downloaded_file.pdf
```

