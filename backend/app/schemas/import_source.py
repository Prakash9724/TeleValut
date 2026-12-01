from datetime import datetime
from typing import Dict, List, Optional
from pydantic import BaseModel


class ChannelDiscoveryItem(BaseModel):
    id: int
    title: str
    username: Optional[str] = None
    participants_count: Optional[int] = None
    is_creator: bool = False
    is_admin: bool = False
    is_connected: bool = False
    connected_source_id: Optional[str] = None
    type: str = "channel"  # "channel", "supergroup", "saved_messages"


class ImportConnectRequest(BaseModel):
    channel_id: int


class ImportSourceResponse(BaseModel):
    id: str
    user_id: int
    tg_channel_id: int
    title: str
    username: Optional[str] = None
    last_synced_message_id: Optional[int] = 0
    last_synced_at: Optional[datetime] = None
    auto_sync: str = "off"
    status: str = "idle"
    destination: str = "by_year_month"
    root_folder_id: Optional[str] = None
    use_caption_as_name: bool = False
    total_files_indexed: Optional[int] = 0
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class CategoryCount(BaseModel):
    count: int = 0
    bytes: int = 0


class ScanPreviewResponse(BaseModel):
    source_id: str
    total_messages: int = 0
    total_media: int = 0
    total_bytes: int = 0
    categories: Dict[str, CategoryCount] = {}
    oldest_date: Optional[datetime] = None
    newest_date: Optional[datetime] = None
    non_media_count: int = 0
    already_indexed_count: int = 0
    job_id: Optional[str] = None


class ImportStartRequest(BaseModel):
    destination: str = "by_year_month"  # "single_folder", "by_year_month", "by_year"
    root_folder_id: Optional[str] = None
    include_types: Optional[List[str]] = None
    skip_existing: bool = True
    use_caption_as_name: bool = False
    auto_sync: Optional[str] = "off"


class ImportJobProgress(BaseModel):
    job_id: str
    source_id: str
    status: str = "running"  # "running", "paused", "completed", "cancelled", "failed"
    total: int = 0
    processed: int = 0
    imported: int = 0
    skipped: int = 0
    errors: int = 0
    current_file_name: Optional[str] = None
    eta_seconds: Optional[float] = None
    error_message: Optional[str] = None


class SyncResponse(BaseModel):
    source_id: str
    new_files_imported: int = 0
    missing_files_flagged: int = 0
    last_synced_message_id: int = 0
    last_synced_at: datetime
    status: str = "success"

