from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, Field


class FolderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    parent_id: Optional[str] = None


class FolderUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    parent_id: Optional[str] = None


class BreadcrumbItem(BaseModel):
    id: Optional[str]
    name: str


class FolderResponse(BaseModel):
    id: str
    name: str
    parent_id: Optional[str] = None
    created_at: datetime
    updated_at: Optional[datetime] = None
    subfolders_count: int = 0
    files_count: int = 0
    is_favorite: bool = False

    class Config:
        from_attributes = True


class FolderDetailResponse(BaseModel):
    folder: Optional[FolderResponse] = None  # None when viewing root
    breadcrumbs: List[BreadcrumbItem]
    subfolders: List[FolderResponse]
    files: List["FileResponse"]  # forward ref
    total_files: int = 0
    next_cursor: Optional[str] = None
    has_more: bool = False

