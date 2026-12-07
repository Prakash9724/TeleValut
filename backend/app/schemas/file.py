from datetime import datetime
from typing import Dict, List, Optional
from pydantic import BaseModel


class FileListItem(BaseModel):
    id: str
    name: str
    size: int
    mime_type: str
    category: str = "other"
    subtype: str = "other"
    folder_id: Optional[str] = None
    is_encrypted: bool = False
    width: Optional[int] = None
    height: Optional[int] = None
    aspect_ratio: Optional[float] = None
    dominant_color: Optional[str] = None
    blurhash: Optional[str] = None
    tiny_data_uri: Optional[str] = None
    duration_seconds: Optional[float] = None
    has_thumbnail: bool = False
    thumbnail_status: str = "pending"
    taken_at: Optional[datetime] = None
    source: str = "upload"
    is_compressed_photo: bool = False
    grouped_id: Optional[int] = None
    description: Optional[str] = None
    duplicate_of: Optional[str] = None
    is_missing: bool = False
    is_lost: bool = False
    is_favorite: bool = False
    last_check_result: Optional[str] = None
    last_verified_at: Optional[datetime] = None
    consecutive_failures: int = 0
    created_at: datetime
    updated_at: Optional[datetime] = None
    deleted_at: Optional[datetime] = None
    folder_path: Optional[str] = None
    is_shared: bool = False
    parts_count: Optional[int] = None

    class Config:
        from_attributes = True


class FileResponse(FileListItem):
    sha256: Optional[str] = None
    tg_message_id: Optional[int] = None
    tg_channel_id: Optional[int] = None
    thumbnail_path: Optional[str] = None

    class Config:
        from_attributes = True


class FileUpdate(BaseModel):
    name: Optional[str] = None
    folder_id: Optional[str] = None


class FileListResponse(BaseModel):
    files: List[FileListItem]
    total: int
    next_cursor: Optional[str] = None
    has_more: bool = False
    subtype_counts: Optional[Dict[str, int]] = None
    total: int
    next_cursor: Optional[str] = None
    has_more: bool = False


# Resolve forward ref in FolderDetailResponse
from app.schemas.folder import FolderDetailResponse
FolderDetailResponse.model_rebuild()
