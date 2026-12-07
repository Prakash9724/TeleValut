import uuid
from datetime import datetime, timezone
from sqlalchemy import BigInteger, Column, DateTime, Float, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import relationship
from app.database import Base


class SyncRun(Base):
    """Persistent summary of a sync or backup run (channel import or mobile device backup)."""

    __tablename__ = "sync_runs"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    source = Column(String(255), nullable=False)
    source_id = Column(String(128), nullable=True, index=True)
    type = Column(String(16), nullable=False, default="import")  # "device" | "import"
    job_id = Column(String(36), nullable=True, index=True)
    started_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False, index=True)
    finished_at = Column(DateTime, nullable=True)
    status = Column(String(32), default="running", nullable=False, index=True)  # running, paused, completed, failed, cancelled
    phase = Column(String(32), default="counting", nullable=False)  # counting, indexing, previews, uploading, done
    total_count = Column(Integer, default=0, nullable=False)
    synced_count = Column(Integer, default=0, nullable=False)
    photo_count = Column(Integer, default=0, nullable=False)
    video_count = Column(Integer, default=0, nullable=False)
    document_count = Column(Integer, default=0, nullable=False)
    audio_count = Column(Integer, default=0, nullable=False)
    other_count = Column(Integer, default=0, nullable=False)
    bytes_total = Column(BigInteger, default=0, nullable=False)
    failed_count = Column(Integer, default=0, nullable=False)
    skipped_count = Column(Integer, default=0, nullable=False)
    items_per_s = Column(Float, default=0.0, nullable=False)
    eta_seconds = Column(Float, nullable=True)
    error_summary = Column(Text, nullable=True)

    user = relationship("User")

    __table_args__ = (
        Index("ix_sync_runs_user_started", "user_id", "started_at"),
    )


class SyncItem(Base):
    """Batch-recorded item outcomes for a SyncRun, supporting fast cursor pagination and error grouping."""

    __tablename__ = "sync_items"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    run_id = Column(String(36), ForeignKey("sync_runs.id", ondelete="CASCADE"), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    file_id = Column(String(36), nullable=True)
    file_ref = Column(String(255), nullable=True)
    name = Column(String(255), nullable=False)
    kind = Column(String(32), default="other", nullable=False)  # photo, video, document, audio, archive, other
    size = Column(BigInteger, default=0, nullable=False)
    status = Column(String(32), default="synced", nullable=False)  # queued, processing, synced, failed, skipped
    error_code = Column(String(64), nullable=True)  # no_permission, file_too_large, telegram_wait, network, other
    error_message = Column(Text, nullable=True)
    processed_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

    run = relationship("SyncRun")

    __table_args__ = (
        Index("ix_sync_items_run_status", "run_id", "status"),
        Index("ix_sync_items_run_processed", "run_id", "processed_at"),
        Index("ix_sync_items_user_status", "user_id", "status"),
    )
