import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship
from app.database import Base


class File(Base):
    __tablename__ = "files"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    folder_id = Column(String(36), ForeignKey("folders.id", ondelete="SET NULL"), nullable=True, index=True)
    name = Column(String(255), nullable=False)
    size = Column(BigInteger, nullable=False)
    mime_type = Column(String(128), default="application/octet-stream", nullable=False)
    sha256 = Column(String(64), index=True, nullable=True)
    tg_message_id = Column(BigInteger, nullable=False)
    tg_channel_id = Column(BigInteger, nullable=False)
    is_encrypted = Column(Boolean, default=False, nullable=False)
    thumbnail_path = Column(String(512), nullable=True)
    width = Column(Integer, nullable=True)
    height = Column(Integer, nullable=True)
    aspect_ratio = Column(Float, nullable=True)
    dominant_color = Column(String(7), nullable=True)
    blurhash = Column(String(64), nullable=True)
    tiny_data_uri = Column(Text, nullable=True)
    duration_seconds = Column(Float, nullable=True)
    has_thumbnail = Column(Boolean, default=False, nullable=False)
    thumbnail_status = Column(String(16), default="pending", nullable=False)
    thumbnail_attempts = Column(Integer, default=0, nullable=False)
    thumbnail_last_error = Column(Text, nullable=True)
    thumbnail_next_retry_at = Column(DateTime, nullable=True)
    taken_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))
    deleted_at = Column(DateTime, nullable=True, index=True)

    # Import and sync fields
    source = Column(String(32), default="uploaded", nullable=False)  # "uploaded", "imported"
    is_compressed_photo = Column(Boolean, default=False, nullable=False)
    grouped_id = Column(BigInteger, nullable=True, index=True)  # album grouping
    description = Column(Text, nullable=True)  # message caption
    duplicate_of = Column(String(36), nullable=True)
    is_missing = Column(Boolean, default=False, nullable=False)  # marked missing if deleted in Telegram
    tg_document_id = Column(BigInteger, nullable=True, index=True)
    is_favorite = Column(Boolean, default=False, nullable=False, index=True)

    # Integrity check fields (Feature T1-2)
    last_verified_at = Column(DateTime, nullable=True, index=True)
    last_check_result = Column(String(32), nullable=True)
    consecutive_failures = Column(Integer, default=0, nullable=False)
    is_lost = Column(Boolean, default=False, nullable=False)

    # Locked folder fields (Feature T1-5)
    vault_id = Column(String(36), nullable=True, index=True)
    is_locked = Column(Boolean, default=False, nullable=False, index=True)
    encrypted_meta = Column(Text, nullable=True)
    opaque_name = Column(String(255), nullable=True)
    ciphertext_hash = Column(String(64), nullable=True, index=True)

    user = relationship("User", back_populates="files")
    folder = relationship("Folder", back_populates="files")
    parts = relationship("FilePart", back_populates="file", cascade="all, delete-orphan")
    share_links = relationship("ShareLink", back_populates="file", cascade="all, delete-orphan")

    __table_args__ = (
        UniqueConstraint("tg_channel_id", "tg_message_id", name="uq_files_channel_message"),
    )
