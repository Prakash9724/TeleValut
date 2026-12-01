from typing import Optional
from pydantic import BaseModel
from app.schemas.file import FileResponse


class CheckDuplicateRequest(BaseModel):
    sha256: str
    name: str
    size: int
    folder_id: Optional[str] = None


class CheckDuplicateResponse(BaseModel):
    exists: bool
    file: Optional[FileResponse] = None


class UploadInitRequest(BaseModel):
    file_name: str
    total_size: int
    mime_type: Optional[str] = "application/octet-stream"
    sha256: str
    folder_id: Optional[str] = None
    keep_both: bool = False
    is_locked: bool = False
    encrypted_meta: Optional[str] = None
    vault_id: Optional[str] = None
    opaque_name: Optional[str] = None


class UploadInitResponse(BaseModel):
    upload_id: str
    chunk_size: int
    max_part_size: int
    total_parts: int
    is_premium: bool
    received_bytes: int


class UploadChunkResponse(BaseModel):
    upload_id: str
    received_bytes: int
    total_size: int
    progress: float
    done: bool


class UploadStatusResponse(BaseModel):
    upload_id: str
    file_name: str
    status: str  # queued, uploading_server, saving_telegram, completed, failed, flood_wait
    stage: str   # "Sending to server" or "Saving to Telegram"
    received_bytes: int
    total_size: int
    progress: float
    current_part: int
    total_parts: int
    error: Optional[str] = None
    wait_seconds: Optional[int] = None

