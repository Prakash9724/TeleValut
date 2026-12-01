import uuid
from datetime import datetime, timezone
from sqlalchemy import BigInteger, Boolean, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import relationship
from app.database import Base


class ImportSource(Base):
    __tablename__ = "import_sources"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    tg_channel_id = Column(BigInteger, nullable=False, index=True)
    access_hash = Column(BigInteger, nullable=True)
    title = Column(String(255), nullable=False)
    username = Column(String(255), nullable=True)
    last_synced_message_id = Column(BigInteger, default=0, nullable=True)
    last_synced_at = Column(DateTime, nullable=True)
    auto_sync = Column(String(32), default="off", nullable=False)  # "off", "15m", "1h", "1d", "realtime"
    status = Column(String(32), default="idle", nullable=False)    # "idle", "scanning", "importing", "synced", "error"
    destination = Column(String(32), default="by_year_month", nullable=False)  # "single_folder", "by_year_month", "by_year"
    root_folder_id = Column(String(36), nullable=True)
    use_caption_as_name = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    user = relationship("User", back_populates="import_sources")

