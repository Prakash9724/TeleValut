import uuid
from datetime import datetime, timezone
from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import relationship
from app.database import Base


class Device(Base):
    __tablename__ = "devices"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    device_name = Column(String(255), nullable=False)
    device_id = Column(String(128), index=True, nullable=False)
    model = Column(String(255), nullable=True)
    platform = Column(String(32), default="android", nullable=False)
    app_version = Column(String(32), nullable=True)
    auto_backup_enabled = Column(Boolean, default=True, nullable=False)
    pending_sync_count = Column(Integer, default=0, nullable=False)
    last_sync_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

    user = relationship("User", back_populates="devices")
