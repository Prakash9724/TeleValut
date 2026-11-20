from datetime import datetime
from typing import List, Literal, Optional
from pydantic import BaseModel


class TrashItem(BaseModel):
    id: str
    type: Literal["file", "folder"]
    name: str
    size: Optional[int] = None
    mime_type: Optional[str] = None
    deleted_at: datetime
    days_remaining: int  # e.g., 30 - elapsed_days


class TrashListResponse(BaseModel):
    items: List[TrashItem]
    total: int


class RestoreResponse(BaseModel):
    id: str
    type: Literal["file", "folder"]
    name: str
    message: str


class EmptyTrashResponse(BaseModel):
    purged_files: int
    purged_folders: int
    message: str

