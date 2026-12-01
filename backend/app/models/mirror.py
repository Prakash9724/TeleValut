"""
SQLAlchemy models for Feature T1-3: Redundant Copy (Mirrors).

Defines:
- MirrorTarget: Secondary backup locations (Local folder, S3-compatible, Telegram channel)
- MirrorItem: Per-part / per-file replication tracking, status, and retention on each target
"""

import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship
from app.database import Base


class MirrorTarget(Base):
    __tablename__ = "mirror_targets"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)

    name = Column(String(128), nullable=False)
    target_type = Column(String(32), nullable=False)  # "local", "s3", "telegram"
    status = Column(String(32), default="healthy", nullable=False, index=True)  # "healthy", "syncing", "paused", "attention", "disabled"
    is_enabled = Column(Boolean, default=True, nullable=False)

    # JSON configuration:
    # - local: {"path": "/mnt/backup"}
    # - s3: {"endpoint_url": "...", "region": "...", "bucket": "...", "access_key": "...", "secret_key_encrypted": "...", "path_prefix": "...", "use_ssl": true, "sse": false}
    # - telegram: {"channel_id": 123, "access_hash": 456, "mode": "same_account"|"another_account", "secondary_session_encrypted": "..."}
    config_json = Column(Text, nullable=False)

    # Scope & filters JSON:
    # {"type": "whole_library"|"selected_folders"|"exclude_folders", "folder_ids": [...], "only_favorites": false, "file_types": [...], "min_age_days": 0}
    scope_json = Column(Text, nullable=True)

    # Schedule & throttling
    schedule_type = Column(String(32), default="continuous", nullable=False)  # "continuous", "hourly", "daily", "manual"
    schedule_time = Column(String(5), nullable=True)  # e.g., "03:00"
    bandwidth_limit_kbps = Column(Integer, default=0, nullable=False)  # 0 = unlimited

    # Retention & delete policy
    delete_policy = Column(String(32), default="never", nullable=False)  # "never", "retention_days"
    retention_days = Column(Integer, default=30, nullable=False)

    # Client-side encryption for cloud targets
    encryption_enabled = Column(Boolean, default=False, nullable=False)
    encryption_salt = Column(String(64), nullable=True)
    encryption_key_check = Column(String(128), nullable=True)

    # Aggregate counters
    total_items = Column(Integer, default=0, nullable=False)
    mirrored_items = Column(Integer, default=0, nullable=False)
    failed_items = Column(Integer, default=0, nullable=False)
    total_bytes = Column(BigInteger, default=0, nullable=False)
    mirrored_bytes = Column(BigInteger, default=0, nullable=False)

    last_run_at = Column(DateTime, nullable=True)
    last_error = Column(Text, nullable=True)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    user = relationship("User")
    items = relationship("MirrorItem", back_populates="target", cascade="all, delete-orphan")


class MirrorItem(Base):
    __tablename__ = "mirror_items"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    target_id = Column(String(36), ForeignKey("mirror_targets.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id = Column(String(36), ForeignKey("files.id", ondelete="CASCADE"), nullable=False, index=True)
    part_id = Column(String(36), ForeignKey("file_parts.id", ondelete="CASCADE"), nullable=True, index=True)

    # Storage key on mirror target, e.g. "files/e3/e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    object_key = Column(String(512), nullable=False)

    status = Column(String(32), default="pending", nullable=False, index=True)  # "pending", "mirrored", "failed", "deleted"
    part_sha256 = Column(String(64), nullable=False)
    bytes_transferred = Column(BigInteger, default=0, nullable=False)
    consecutive_failures = Column(Integer, default=0, nullable=False)
    last_error = Column(Text, nullable=True)

    mirrored_at = Column(DateTime, nullable=True)
    last_verified_at = Column(DateTime, nullable=True)
    deleted_from_source_at = Column(DateTime, nullable=True)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    target = relationship("MirrorTarget", back_populates="items")
    file = relationship("File")
    part = relationship("FilePart")

    __table_args__ = (
        UniqueConstraint("target_id", "file_id", "part_id", name="uq_mirror_target_file_part"),
        Index("ix_mirror_items_target_status", "target_id", "status"),
        Index("ix_mirror_items_target_verified", "target_id", "last_verified_at"),
    )
