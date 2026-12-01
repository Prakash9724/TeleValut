"""
Locked Vault Model for TeleVault Tier 1 Feature T1-5 (Locked Folder).

Guarantees:
- Client-side zero-knowledge encryption: server never sees VMK, KEK, or passphrases.
- Server stores only KDF parameters, salt, and wrapped VMK keys.
- Changing passphrase only re-wraps the VMK.
- Recovery key allows re-wrapping VMK if passphrase is forgotten.
"""

import uuid
from datetime import datetime, timezone
from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import relationship
from app.database import Base


class LockedVault(Base):
    __tablename__ = "locked_vaults"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True, index=True)
    kdf_params = Column(Text, nullable=False)  # JSON: algorithm, memory_cost, iterations, parallelism
    salt = Column(String(64), nullable=False)  # 16-byte random salt in hex
    wrapped_vmk = Column(Text, nullable=False)  # Base64/hex of IV + ciphertext + tag of VMK wrapped with KEK
    wrapped_vmk_recovery = Column(Text, nullable=False)  # Base64/hex of IV + ciphertext + tag of VMK wrapped with Recovery Key
    key_version = Column(Integer, default=1, nullable=False)
    auto_lock_minutes = Column(Integer, default=5, nullable=False)
    lock_on_tab_hidden = Column(Boolean, default=False, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    user = relationship("User", backref="locked_vault", uselist=False)
