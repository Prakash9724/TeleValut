from datetime import datetime, timezone
from sqlalchemy import BigInteger, Boolean, Column, DateTime, Integer, String, Text
from sqlalchemy.orm import relationship
from app.database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    telegram_user_id = Column(BigInteger, unique=True, index=True, nullable=False)
    phone_number = Column(String(32), nullable=True)
    first_name = Column(String(128), nullable=True)
    username = Column(String(128), nullable=True)
    session_encrypted = Column(Text, nullable=False)
    storage_channel_id = Column(BigInteger, nullable=True)
    storage_channel_access_hash = Column(BigInteger, nullable=True)
    is_premium = Column(Boolean, default=False, nullable=False)
    vault_id = Column(String(36), nullable=True, index=True)
    caption_privacy = Column(String(16), default="readable", nullable=False)  # readable or encrypted
    vault_salt = Column(String(64), nullable=True)
    vault_key_check = Column(String(128), nullable=True)
    last_checkpoint_at = Column(DateTime, nullable=True)
    last_checkpoint_msg_id = Column(BigInteger, nullable=True)

    # Integrity check settings (Feature T1-2)
    integrity_enabled = Column(Boolean, default=True, nullable=False)
    integrity_daily_budget_bytes = Column(BigInteger, default=5 * 1024 * 1024 * 1024, nullable=False)  # 5 GB default
    integrity_window_start = Column(String(5), default="01:00", nullable=False)
    integrity_window_end = Column(String(5), default="06:00", nullable=False)
    integrity_max_concurrent = Column(Integer, default=1, nullable=False)
    integrity_bytes_checked_today = Column(BigInteger, default=0, nullable=False)
    integrity_budget_date = Column(String(10), nullable=True)  # YYYY-MM-DD
    last_integrity_run_at = Column(DateTime, nullable=True)

    # TOTP Two-Factor Authentication & Audit Trail (Feature T1-4)
    totp_enabled = Column(Boolean, default=False, nullable=False)
    totp_secret_encrypted = Column(Text, nullable=True)
    totp_last_counter = Column(BigInteger, default=0, nullable=False)
    totp_failed_attempts = Column(Integer, default=0, nullable=False)
    totp_locked_until = Column(DateTime, nullable=True)
    audit_retention_days = Column(Integer, default=180, nullable=False)
    send_telegram_alerts = Column(Boolean, default=True, nullable=False)

    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    files = relationship("File", back_populates="user", cascade="all, delete-orphan")
    folders = relationship("Folder", back_populates="user", cascade="all, delete-orphan")
    upload_jobs = relationship("UploadJob", back_populates="user", cascade="all, delete-orphan")
    devices = relationship("Device", back_populates="user", cascade="all, delete-orphan")
    import_sources = relationship("ImportSource", back_populates="user", cascade="all, delete-orphan")
