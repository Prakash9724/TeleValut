import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import relationship
from app.database import Base


class IntegrityCheck(Base):
    __tablename__ = "integrity_checks"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    file_id = Column(String(36), ForeignKey("files.id", ondelete="CASCADE"), nullable=False, index=True)
    part_id = Column(String(36), ForeignKey("file_parts.id", ondelete="CASCADE"), nullable=True, index=True)
    
    # Check type: "exists" | "deep"
    check_type = Column(String(16), nullable=False)
    
    # Result: "ok" | "missing" | "size_mismatch" | "hash_mismatch" | "media_missing" | "error" | "baselined"
    result = Column(String(32), nullable=False, index=True)
    
    bytes_checked = Column(BigInteger, default=0, nullable=False)
    duration_ms = Column(Integer, default=0, nullable=False)
    error = Column(Text, nullable=True)
    checked_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False, index=True)

    user = relationship("User")
    file = relationship("File")
    part = relationship("FilePart")

    __table_args__ = (
        Index("ix_integrity_part_checked", "part_id", "checked_at"),
        Index("ix_integrity_file_checked", "file_id", "checked_at"),
        Index("ix_integrity_user_checked", "user_id", "checked_at"),
        Index("ix_integrity_result_checked", "result", "checked_at"),
    )
