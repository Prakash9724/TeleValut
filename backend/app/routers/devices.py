from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
import uuid
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.device import Device
from app.models.file import File as FileModel
from app.models.user import User
from app.services.audit import audit

router = APIRouter(tags=["mobile-sync"])


class DeviceRegisterRequest(BaseModel):
    device_id: str = Field(..., min_length=2, max_length=128)
    device_name: str = Field(..., min_length=1, max_length=255)
    model: Optional[str] = Field(None, max_length=255)
    platform: str = Field("android", max_length=32)
    app_version: Optional[str] = Field(None, max_length=32)
    auto_backup_enabled: bool = True
    pending_sync_count: int = Field(0, ge=0)


class DeviceUpdateRequest(BaseModel):
    device_name: Optional[str] = Field(None, min_length=1, max_length=255)
    auto_backup_enabled: Optional[bool] = None
    pending_sync_count: Optional[int] = Field(None, ge=0)
    mark_synced: bool = False


class SyncCheckRequest(BaseModel):
    hashes: List[str] = Field(default_factory=list, max_length=1000)
    device_id: Optional[str] = Field(None, max_length=128)
    pending_count: Optional[int] = Field(None, ge=0)


def _serialize_device(d: Device) -> Dict[str, Any]:
    return {
        "id": d.id,
        "device_id": d.device_id,
        "name": d.device_name,
        "device_name": d.device_name,
        "model": d.model or d.device_name,
        "platform": d.platform or "android",
        "app_version": d.app_version,
        "last_sync_at": d.last_sync_at.isoformat() if d.last_sync_at else None,
        "auto_backup_enabled": bool(d.auto_backup_enabled),
        "pending_sync_count": int(d.pending_sync_count or 0),
        "created_at": d.created_at.isoformat() if d.created_at else None,
    }


@router.get("/devices")
def list_devices(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists companion mobile devices registered for this user."""
    devices = (
        db.query(Device)
        .filter(Device.user_id == current_user.id)
        .order_by(Device.last_sync_at.desc(), Device.created_at.desc())
        .all()
    )
    return {"devices": [_serialize_device(d) for d in devices]}


@router.post("/devices/register", status_code=status.HTTP_201_CREATED)
@router.post("/devices", status_code=status.HTTP_201_CREATED)
async def register_device(
    req: DeviceRegisterRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Registers or updates a companion mobile device."""
    existing = (
        db.query(Device)
        .filter(Device.user_id == current_user.id, Device.device_id == req.device_id)
        .first()
    )
    now = datetime.now(timezone.utc)
    if existing:
        existing.device_name = req.device_name
        existing.model = req.model or existing.model
        existing.platform = req.platform or existing.platform
        existing.app_version = req.app_version or existing.app_version
        existing.auto_backup_enabled = req.auto_backup_enabled
        existing.pending_sync_count = req.pending_sync_count
        db.commit()
        db.refresh(existing)
        return _serialize_device(existing)

    device = Device(
        id=str(uuid.uuid4()),
        user_id=current_user.id,
        device_id=req.device_id,
        device_name=req.device_name,
        model=req.model or req.device_name,
        platform=req.platform or "android",
        app_version=req.app_version,
        auto_backup_enabled=req.auto_backup_enabled,
        pending_sync_count=req.pending_sync_count,
        last_sync_at=None,
        created_at=now,
    )
    db.add(device)
    db.commit()
    db.refresh(device)

    await audit(
        event_type="device.registered",
        severity="info",
        target_type="device",
        target_id=device.id,
        user_id=current_user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
        details={"device_name": device.device_name, "platform": device.platform},
    )
    return _serialize_device(device)


@router.patch("/devices/{device_row_id}")
def update_device(
    device_row_id: str,
    req: DeviceUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Updates mobile device backup settings or sync counters."""
    device = (
        db.query(Device)
        .filter(Device.id == device_row_id, Device.user_id == current_user.id)
        .first()
    )
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")

    if req.device_name is not None:
        device.device_name = req.device_name
    if req.auto_backup_enabled is not None:
        device.auto_backup_enabled = req.auto_backup_enabled
    if req.pending_sync_count is not None:
        device.pending_sync_count = req.pending_sync_count
    if req.mark_synced:
        device.last_sync_at = datetime.now(timezone.utc)

    db.commit()
    db.refresh(device)
    return _serialize_device(device)


@router.delete("/devices/{device_row_id}", status_code=status.HTTP_204_NO_CONTENT)
async def disconnect_device(
    device_row_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Disconnects and removes a companion mobile device."""
    device = (
        db.query(Device)
        .filter(Device.id == device_row_id, Device.user_id == current_user.id)
        .first()
    )
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")

    dev_name = device.device_name
    db.delete(device)
    db.commit()

    await audit(
        event_type="device.disconnected",
        severity="notice",
        target_type="device",
        target_id=device_row_id,
        user_id=current_user.id,
        ip_address=request.client.host if request.client else None,
        user_agent=request.headers.get("user-agent", ""),
        details={"device_name": dev_name},
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/sync/check")
def check_mobile_sync_hashes(
    req: SyncCheckRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Batch hash deduplication endpoint for mobile auto-backup.
    Returns which SHA-256 hashes already exist in the user's non-locked Drive.
    """
    seen = set()
    unique_hashes: List[str] = []
    for raw in req.hashes:
        h = (raw or "").strip().lower()
        if h and h not in seen:
            seen.add(h)
            unique_hashes.append(h)

    existing_set = set()
    if unique_hashes:
        rows = (
            db.query(FileModel.sha256)
            .filter(
                FileModel.user_id == current_user.id,
                FileModel.deleted_at == None,
                FileModel.is_locked == False,
                FileModel.sha256.in_(unique_hashes),
            )
            .all()
        )
        existing_set = {r[0].lower() for r in rows if r[0]}

    existing_hashes = [h for h in unique_hashes if h in existing_set]
    missing_hashes = [h for h in unique_hashes if h not in existing_set]

    if req.device_id:
        device = (
            db.query(Device)
            .filter(Device.user_id == current_user.id, Device.device_id == req.device_id)
            .first()
        )
        if device:
            device.last_sync_at = datetime.now(timezone.utc)
            if req.pending_count is not None:
                device.pending_sync_count = req.pending_count
            db.commit()

    return {
        "existing_hashes": existing_hashes,
        "missing_hashes": missing_hashes,
        "total_checked": len(unique_hashes),
    }
