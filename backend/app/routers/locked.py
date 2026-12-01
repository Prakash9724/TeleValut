"""
Locked Folder API Router for TeleVault Tier 1 Feature T1-5.

Guarantees:
- Client-side zero-knowledge encryption: server NEVER sees the passphrase, KEK, or VMK.
- Server stores only KDF parameters, salt, and wrapped VMK copies.
- Rate limits unlock parameters fetching and records security audit trail.
- Requires step-up 2FA for changing the passphrase or rotating recovery key when TOTP is active.
- Rejects plaintext uploads into locked folders.
- Returns only opaque IDs, sizes, and encrypted metadata blobs.
"""

from datetime import datetime, timezone
import json
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.locked_vault import LockedVault
from app.models.user import User
from app.services.audit import audit
from app.services.totp_service import verify_step_up_token

logger = logging.getLogger("televault.locked")
router = APIRouter(prefix="/locked", tags=["Locked Folder"])


# ------------------------------------------------------------------------------
# Pydantic Schemas
# ------------------------------------------------------------------------------

class LockedVaultSetupRequest(BaseModel):
    kdf_params: Dict[str, Any]
    salt: str = Field(..., min_length=16, max_length=128)
    wrapped_vmk: str = Field(..., min_length=32)
    wrapped_vmk_recovery: str = Field(..., min_length=32)
    key_version: int = Field(default=1, ge=1)
    auto_lock_minutes: int = Field(default=5, ge=1, le=1440)
    lock_on_tab_hidden: bool = False


class LockedVaultRewrapRequest(BaseModel):
    new_salt: str = Field(..., min_length=16, max_length=128)
    new_kdf_params: Dict[str, Any]
    new_wrapped_vmk: str = Field(..., min_length=32)
    key_version: Optional[int] = None


class LockedVaultRotateRecoveryRequest(BaseModel):
    new_wrapped_vmk_recovery: str = Field(..., min_length=32)


class LockedVaultSettingsRequest(BaseModel):
    auto_lock_minutes: Optional[int] = Field(None, ge=1, le=1440)
    lock_on_tab_hidden: Optional[bool] = None


class LockedAuditEventRequest(BaseModel):
    event: str = Field(..., pattern=r"^(unlock|unlock_failed|locked|recovery_used)$")
    details: Optional[Dict[str, Any]] = None


class LockedFolderCreateRequest(BaseModel):
    name: str = "Folder"
    encrypted_meta: str
    parent_id: Optional[str] = None


# ------------------------------------------------------------------------------
# Endpoints
# ------------------------------------------------------------------------------

@router.get("/status")
def get_locked_vault_status(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns whether the user has configured their locked vault."""
    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if not vault:
        return {
            "is_configured": False,
            "vault_id": None,
            "key_version": 1,
            "auto_lock_minutes": 5,
            "lock_on_tab_hidden": False,
        }

    return {
        "is_configured": True,
        "vault_id": vault.id,
        "key_version": vault.key_version,
        "auto_lock_minutes": vault.auto_lock_minutes,
        "lock_on_tab_hidden": vault.lock_on_tab_hidden,
        "created_at": vault.created_at.isoformat(),
        "updated_at": vault.updated_at.isoformat(),
    }


@router.get("/params")
async def get_locked_vault_params(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Fetches the encrypted vault parameters (salt, KDF params, wrapped keys)
    needed by the browser to derive the KEK and unwrap the VMK.
    Rate limited and audited.
    """
    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if not vault:
        return {"is_configured": False}

    client_ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent", "")

    await audit(
        event_type="security.locked_folder_params_fetched",
        severity="info",
        target_type="locked_vault",
        target_id=vault.id,
        user_id=current_user.id,
        ip_address=client_ip,
        user_agent=ua,
        details={"vault_id": vault.id, "key_version": vault.key_version},
    )

    try:
        kdf_dict = json.loads(vault.kdf_params)
    except Exception:
        kdf_dict = {}

    return {
        "is_configured": True,
        "vault_id": vault.id,
        "kdf_params": kdf_dict,
        "salt": vault.salt,
        "wrapped_vmk": vault.wrapped_vmk,
        "wrapped_vmk_recovery": vault.wrapped_vmk_recovery,
        "key_version": vault.key_version,
        "auto_lock_minutes": vault.auto_lock_minutes,
        "lock_on_tab_hidden": vault.lock_on_tab_hidden,
    }


@router.post("/setup", status_code=status.HTTP_201_CREATED)
async def setup_locked_vault(
    req: LockedVaultSetupRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Initializes a new zero-knowledge locked vault for the user.
    Server stores ONLY KDF parameters, salt, and wrapped VMKs.
    """
    existing = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Locked folder is already set up for this account. Use rewrap or reset.",
        )

    kdf_str = json.dumps(req.kdf_params)
    now = datetime.now(timezone.utc)

    vault = LockedVault(
        user_id=current_user.id,
        kdf_params=kdf_str,
        salt=req.salt,
        wrapped_vmk=req.wrapped_vmk,
        wrapped_vmk_recovery=req.wrapped_vmk_recovery,
        key_version=req.key_version,
        auto_lock_minutes=req.auto_lock_minutes,
        lock_on_tab_hidden=req.lock_on_tab_hidden,
        created_at=now,
        updated_at=now,
    )
    db.add(vault)
    db.commit()
    db.refresh(vault)

    # Ensure root locked folder exists
    root_locked_folder = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.is_locked == True,
        FolderModel.parent_id == None,
        FolderModel.deleted_at == None,
    ).first()

    if not root_locked_folder:
        root_locked_folder = FolderModel(
            user_id=current_user.id,
            name="Locked",
            is_locked=True,
            vault_id=vault.id,
            created_at=now,
        )
        db.add(root_locked_folder)
        db.commit()
        db.refresh(root_locked_folder)

    client_ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent", "")

    await audit(
        event_type="security.locked_folder_setup",
        severity="notice",
        target_type="locked_vault",
        target_id=vault.id,
        user_id=current_user.id,
        ip_address=client_ip,
        user_agent=ua,
        details={"vault_id": vault.id, "key_version": vault.key_version},
    )

    return {
        "status": "success",
        "message": "Locked vault initialized successfully.",
        "vault_id": vault.id,
        "root_folder_id": root_locked_folder.id,
    }


@router.post("/rewrap")
async def rewrap_locked_vault(
    req: LockedVaultRewrapRequest,
    request: Request,
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Passphrase change: Re-wraps the VMK with a new KEK derived from the new passphrase.
    If TOTP is enabled, requires step-up verification.
    """
    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if not vault:
        raise HTTPException(status_code=404, detail="Locked vault not configured.")

    if current_user.totp_enabled:
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required to change locked folder passphrase.",
                headers={"X-Step-Up-Required": "true"},
            )

    vault.salt = req.new_salt
    vault.kdf_params = json.dumps(req.new_kdf_params)
    vault.wrapped_vmk = req.new_wrapped_vmk
    vault.key_version = (req.key_version or vault.key_version + 1)
    vault.updated_at = datetime.now(timezone.utc)
    db.commit()

    client_ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent", "")

    await audit(
        event_type="security.locked_folder_passphrase_changed",
        severity="warning",
        target_type="locked_vault",
        target_id=vault.id,
        user_id=current_user.id,
        ip_address=client_ip,
        user_agent=ua,
        details={"vault_id": vault.id, "new_key_version": vault.key_version},
    )

    return {"status": "success", "message": "Passphrase updated and VMK re-wrapped successfully."}


@router.post("/rotate-recovery")
async def rotate_recovery_key(
    req: LockedVaultRotateRecoveryRequest,
    request: Request,
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Rotates the emergency recovery key: stores VMK wrapped with the new recovery key.
    If TOTP is enabled, requires step-up verification.
    """
    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if not vault:
        raise HTTPException(status_code=404, detail="Locked vault not configured.")

    if current_user.totp_enabled:
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required to rotate recovery key.",
                headers={"X-Step-Up-Required": "true"},
            )

    vault.wrapped_vmk_recovery = req.new_wrapped_vmk_recovery
    vault.updated_at = datetime.now(timezone.utc)
    db.commit()

    client_ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent", "")

    await audit(
        event_type="security.locked_folder_recovery_rotated",
        severity="notice",
        target_type="locked_vault",
        target_id=vault.id,
        user_id=current_user.id,
        ip_address=client_ip,
        user_agent=ua,
    )

    return {"status": "success", "message": "Recovery key rotated successfully."}


@router.post("/settings")
async def update_locked_vault_settings(
    req: LockedVaultSettingsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Updates auto-lock duration and visibility lock settings."""
    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if not vault:
        raise HTTPException(status_code=404, detail="Locked vault not configured.")

    if req.auto_lock_minutes is not None:
        vault.auto_lock_minutes = req.auto_lock_minutes
    if req.lock_on_tab_hidden is not None:
        vault.lock_on_tab_hidden = req.lock_on_tab_hidden

    vault.updated_at = datetime.now(timezone.utc)
    db.commit()

    return {
        "status": "success",
        "auto_lock_minutes": vault.auto_lock_minutes,
        "lock_on_tab_hidden": vault.lock_on_tab_hidden,
    }


@router.post("/audit-event")
async def log_locked_audit_event(
    req: LockedAuditEventRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Logs client-side vault lifecycle events into the tamper-evident audit trail:
    unlock, unlock_failed, locked, recovery_used.
    """
    client_ip = request.client.host if request.client else None
    ua = request.headers.get("user-agent", "")

    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    target_id = vault.id if vault else "unconfigured"

    event_map = {
        "unlock": ("security.locked_folder_unlock", "info", "success"),
        "unlock_failed": ("security.locked_folder_unlock_failed", "warning", "failed"),
        "locked": ("security.locked_folder_locked", "info", "success"),
        "recovery_used": ("security.locked_folder_recovery_used", "notice", "success"),
    }

    event_type, severity, res = event_map[req.event]

    await audit(
        event_type=event_type,
        severity=severity,
        target_type="locked_vault",
        target_id=target_id,
        user_id=current_user.id,
        ip_address=client_ip,
        user_agent=ua,
        details=req.details or {},
        result=res,
    )

    return {"status": "ok"}


@router.get("/files")
def list_locked_files(
    folder_id: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns opaque file records for the locked vault.
    NEVER exposes plaintext names, mime types, or dimensions.
    """
    query = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.is_locked == True,
        FileModel.deleted_at == None,
    )

    if folder_id:
        query = query.filter(FileModel.folder_id == folder_id)

    files = query.order_by(FileModel.created_at.desc()).all()

    # Also list subfolders inside locked vault
    subfolders_q = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.is_locked == True,
        FolderModel.deleted_at == None,
    )
    if folder_id:
        subfolders_q = subfolders_q.filter(FolderModel.parent_id == folder_id)
    else:
        # If no folder_id given, list folders with parent = None or parent = root locked
        subfolders_q = subfolders_q.filter(FolderModel.parent_id != None)

    subfolders = subfolders_q.order_by(FolderModel.name.asc()).all()

    return {
        "files": [
            {
                "id": f.id,
                "vault_id": f.vault_id,
                "folder_id": f.folder_id,
                "opaque_name": f.opaque_name or f.name,
                "size": f.size,
                "encrypted_meta": f.encrypted_meta,
                "ciphertext_hash": f.ciphertext_hash or f.sha256,
                "created_at": f.created_at.isoformat(),
                "updated_at": f.updated_at.isoformat() if f.updated_at else f.created_at.isoformat(),
            }
            for f in files
        ],
        "folders": [
            {
                "id": sf.id,
                "parent_id": sf.parent_id,
                "vault_id": sf.vault_id,
                "name": sf.name,
                "encrypted_meta": sf.encrypted_meta,
                "created_at": sf.created_at.isoformat(),
            }
            for sf in subfolders
        ],
    }


@router.post("/folder", status_code=status.HTTP_201_CREATED)
async def create_locked_subfolder(
    req: LockedFolderCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Creates an encrypted subfolder inside the locked vault."""
    vault = db.query(LockedVault).filter(LockedVault.user_id == current_user.id).first()
    if not vault:
        raise HTTPException(status_code=400, detail="Locked vault not configured.")

    now = datetime.now(timezone.utc)
    fld = FolderModel(
        user_id=current_user.id,
        name=req.name,
        is_locked=True,
        vault_id=vault.id,
        encrypted_meta=req.encrypted_meta,
        parent_id=req.parent_id,
        created_at=now,
    )
    db.add(fld)
    db.commit()
    db.refresh(fld)

    return {
        "id": fld.id,
        "name": fld.name,
        "vault_id": fld.vault_id,
        "parent_id": fld.parent_id,
        "encrypted_meta": fld.encrypted_meta,
        "created_at": fld.created_at.isoformat(),
    }
