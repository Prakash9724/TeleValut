from datetime import datetime, timezone
from sqlalchemy import Column, DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import relationship
from app.database import Base


class AuditLog(Base):
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, autoincrement=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True, index=True)
    session_id = Column(String(36), nullable=True)
    event_type = Column(String(64), nullable=False, index=True)  # e.g., auth.login, auth.2fa_enabled, file.delete, etc.
    severity = Column(String(16), default="info", nullable=False)  # "info", "notice", "warning"
    ip_address = Column(String(45), nullable=True)
    ip_coarse = Column(String(45), nullable=True)  # /24 IPv4 or /48 IPv6
    user_agent_summary = Column(String(255), nullable=True)
    country = Column(String(64), nullable=True)
    target_type = Column(String(64), nullable=True)  # e.g., file, folder, user, mirror, device
    target_id = Column(String(128), nullable=True)
    target_label = Column(String(255), nullable=True)
    details_json = Column(Text, nullable=True)
    result = Column(String(16), default="success", nullable=False)  # "success", "failed"
    prev_hash = Column(String(64), nullable=True)  # Cryptographic tamper-evident chain
    row_hash = Column(String(64), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False, index=True)

    __table_args__ = (
        Index("ix_audit_logs_user_ts", "user_id", "created_at"),
        Index("ix_audit_logs_user_event_ts", "user_id", "event_type", "created_at"),
    )

    user = relationship("User")
