from datetime import datetime, timezone
from sqlalchemy import Column, DateTime, String, Text
from app.database import Base


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    phone = Column(String(32), primary_key=True, index=True)
    phone_code_hash = Column(String(128), nullable=False)
    temp_session = Column(Text, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

