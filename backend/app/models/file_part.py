import uuid
from datetime import datetime, timezone
from sqlalchemy import BigInteger, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import relationship
from app.database import Base


class FilePart(Base):
    __tablename__ = "file_parts"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    file_id = Column(String(36), ForeignKey("files.id", ondelete="CASCADE"), nullable=False, index=True)
    part_index = Column(Integer, nullable=False)
    tg_message_id = Column(BigInteger, nullable=False)
    part_size = Column(BigInteger, nullable=False)
    part_sha256 = Column(String(64), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

    file = relationship("File", back_populates="parts")

