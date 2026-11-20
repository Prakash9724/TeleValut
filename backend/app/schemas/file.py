from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel


class FileResponse(BaseModel):
    id: str
    name: str
    size: int
    mime_type: str
    sha256: str
    folder_id: Optional[str] = None
    tg_message_id: int
    tg_channel_id: int
    is_encrypted: bool
    thumbnail_path: Optional[str] = None
    taken_at: Optional[datetime] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    deleted_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class FileUpdate(BaseModel):
    name: Optional[str] = None
    folder_id: Optional[str] = None


class FileListResponse(BaseModel):
    files: List[FileResponse]
    total: int


# Resolve forward ref in FolderDetailResponse
from app.schemas.folder import FolderDetailResponse
FolderDetailResponse.model_rebuild()
