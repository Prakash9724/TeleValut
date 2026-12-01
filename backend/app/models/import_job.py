import uuid
from datetime import datetime, timezone
from sqlalchemy import BigInteger, Column, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import relationship
from app.database import Base


class ImportJob(Base):
    __tablename__ = "import_jobs"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    source_id = Column(String(36), ForeignKey("import_sources.id", ondelete="CASCADE"), nullable=False, index=True)
    status = Column(String(32), default="running", nullable=False)  # counting, running, paused, completed, cancelled, failed
    phase = Column(String(32), default="counting", nullable=False)   # counting, indexing, previews, done
    total = Column(Integer, default=0, nullable=False)
    scanned = Column(Integer, default=0, nullable=False)
    indexed = Column(Integer, default=0, nullable=False)
    skipped = Column(Integer, default=0, nullable=False)
    failed = Column(Integer, default=0, nullable=False)
    bytes_indexed = Column(BigInteger, default=0, nullable=False)
    items_per_s = Column(Float, default=0.0, nullable=False)
    current_file_name = Column(String(255), nullable=True)
    last_message_id = Column(BigInteger, default=0, nullable=False)
    breakdown_json = Column(Text, nullable=True)
    error_message = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    user = relationship("User")
    source = relationship("ImportSource")
