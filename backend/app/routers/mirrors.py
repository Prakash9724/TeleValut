"""
Mirror Router for TeleVault Tier 1 Feature T1-3 (Redundant Copies).

Endpoints:
- GET    /api/mirrors                     - List user's mirror targets with counters and status
- POST   /api/mirrors                     - Add a new mirror target (local, s3, telegram)
- GET    /api/mirrors/overview            - 3-2-1 backup compliance summary
- GET    /api/mirrors/{target_id}         - Target details + failed items list
- PUT    /api/mirrors/{target_id}         - Update target rules, schedule, bandwidth, policy
- DELETE /api/mirrors/{target_id}         - Remove mirror target
- POST   /api/mirrors/{target_id}/test    - Test connection, credentials, and free space
- POST   /api/mirrors/{target_id}/sync    - Trigger manual mirror sync
- POST   /api/mirrors/{target_id}/verify  - Trigger integrity verification against mirror
- POST   /api/mirrors/{target_id}/pause   - Toggle pause / resume target sync
- POST   /api/mirrors/{target_id}/retry   - Retry all failed items for target
- POST   /api/mirrors/{target_id}/restore - Disaster recovery restore from mirror target
"""

import json
import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.mirror import MirrorItem, MirrorTarget
from app.models.user import User
from app.services.audit import audit
from app.services.crypto import encrypt_session
from app.services.job_runner import PRIORITY_MAINTENANCE, job_runner
from app.services.mirror.encryption import generate_encryption_metadata, verify_encryption_metadata
from app.services.mirror_service import (
    instantiate_target,
    restore_library_from_mirror,
)
from app.services.sse_manager import sse_manager

logger = logging.getLogger("televault.mirrors_router")
router = APIRouter(prefix="/mirrors", tags=["Mirrors"])


# ------------------------------------------------------------------------------
# Pydantic Schemas
# ------------------------------------------------------------------------------

class MirrorTargetCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    target_type: str = Field(..., pattern=r"^(local|s3|telegram)$")
    config: Dict[str, Any]
    scope: Optional[Dict[str, Any]] = None
    schedule_type: str = Field(default="continuous", pattern=r"^(continuous|hourly|daily|manual)$")
    schedule_time: Optional[str] = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    bandwidth_limit_kbps: int = Field(default=0, ge=0)
    delete_policy: str = Field(default="never", pattern=r"^(never|retention_days)$")
    retention_days: int = Field(default=30, ge=1, le=3650)
    encryption_enabled: bool = False
    encryption_passphrase: Optional[str] = None


class MirrorTargetUpdateRequest(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=128)
    is_enabled: Optional[bool] = None
    config: Optional[Dict[str, Any]] = None
    scope: Optional[Dict[str, Any]] = None
    schedule_type: Optional[str] = Field(None, pattern=r"^(continuous|hourly|daily|manual)$")
    schedule_time: Optional[str] = Field(None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    bandwidth_limit_kbps: Optional[int] = Field(None, ge=0)
    delete_policy: Optional[str] = Field(None, pattern=r"^(never|retention_days)$")
    retention_days: Optional[int] = Field(None, ge=1, le=3650)


# ------------------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------------------

def _redact_target_config(target_type: str, config: Dict[str, Any]) -> Dict[str, Any]:
    """Ensures secrets (S3 secret_key, Telegram session string) never leak in API output."""
    clean = config.copy()
    if target_type == "s3":
        if "secret_key" in clean:
            clean["secret_key"] = "********"
        if "secret_key_encrypted" in clean:
            clean["secret_key_encrypted"] = "********"
    elif target_type == "telegram":
        if "secondary_session_encrypted" in clean:
            clean["secondary_session_encrypted"] = "********"
    return clean


def _serialize_target(t: MirrorTarget) -> Dict[str, Any]:
    try:
        cfg = json.loads(t.config_json)
    except Exception:
        cfg = {}
    try:
        scope = json.loads(t.scope_json) if t.scope_json else {}
    except Exception:
        scope = {}

    return {
        "id": t.id,
        "name": t.name,
        "target_type": t.target_type,
        "status": t.status,
        "is_enabled": t.is_enabled,
        "config": _redact_target_config(t.target_type, cfg),
        "scope": scope,
        "schedule_type": t.schedule_type,
        "schedule_time": t.schedule_time,
        "bandwidth_limit_kbps": t.bandwidth_limit_kbps,
        "delete_policy": t.delete_policy,
        "retention_days": t.retention_days,
        "encryption_enabled": t.encryption_enabled,
        "total_items": t.total_items,
        "mirrored_items": t.mirrored_items,
        "failed_items": t.failed_items,
        "total_bytes": t.total_bytes,
        "mirrored_bytes": t.mirrored_bytes,
        "last_run_at": t.last_run_at.isoformat() if t.last_run_at else None,
        "last_error": t.last_error,
        "created_at": t.created_at.isoformat(),
        "updated_at": t.updated_at.isoformat(),
    }


# ------------------------------------------------------------------------------
# Endpoints
# ------------------------------------------------------------------------------

@router.get("/overview")
def get_mirrors_overview(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns 3-2-1 backup summary:
    - Primary copy: Telegram
    - Secondary copies: count and status of independent mirror targets
    """
    targets = db.query(MirrorTarget).filter(
        MirrorTarget.user_id == current_user.id,
        MirrorTarget.is_enabled == True,
    ).all()

    # Targets outside Telegram or independent Telegram accounts count towards 3-2-1
    external_targets = [
        t for t in targets
        if t.target_type in ("local", "s3") or (
            t.target_type == "telegram" and json.loads(t.config_json).get("mode") == "another_account"
        )
    ]

    total_mirrored_bytes = sum(t.mirrored_bytes for t in targets)
    total_mirrored_items = sum(t.mirrored_items for t in targets)

    # 3-2-1 rule: 3 copies (Telegram + at least 2 independent targets)
    # or at least 1 external mirror outside Telegram
    has_external_copy = len(external_targets) >= 1

    return {
        "copies_count": 1 + len(targets),
        "primary_storage": "Telegram Channel",
        "mirrors_count": len(targets),
        "external_mirrors_count": len(external_targets),
        "total_mirrored_bytes": total_mirrored_bytes,
        "total_mirrored_items": total_mirrored_items,
        "is_321_compliant": has_external_copy,
        "compliance_badge": "3-2-1 Compliant" if has_external_copy else "1 Copy (Telegram Only)",
        "recommendation": (
            "Protected: Your files are backed up to independent storage."
            if has_external_copy
            else "Notice: Add at least one external mirror (Local Drive or S3) to protect against Telegram account loss."
        ),
    }


@router.get("")
def list_mirror_targets(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists all configured mirror targets for the current user."""
    targets = db.query(MirrorTarget).filter(
        MirrorTarget.user_id == current_user.id
    ).order_by(MirrorTarget.created_at.desc()).all()

    return {"targets": [_serialize_target(t) for t in targets]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_mirror_target(
    req: MirrorTargetCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Creates a new mirror target with validated configuration and encrypted credentials."""
    cfg = req.config.copy()

    # Rule 5: Encrypt secrets at rest before persisting
    if req.target_type == "s3":
        raw_secret = cfg.get("secret_key", "")
        if raw_secret and not raw_secret.startswith("gAAAAA"):
            cfg["secret_key_encrypted"] = encrypt_session(raw_secret)
            cfg.pop("secret_key", None)
    elif req.target_type == "telegram":
        raw_session = cfg.get("secondary_session", "")
        if raw_session:
            cfg["secondary_session_encrypted"] = encrypt_session(raw_session)
            cfg.pop("secondary_session", None)

    salt_hex = None
    check_hex = None
    if req.encryption_enabled and req.encryption_passphrase:
        salt_hex, check_hex = generate_encryption_metadata(req.encryption_passphrase)

    new_target = MirrorTarget(
        user_id=current_user.id,
        name=req.name,
        target_type=req.target_type,
        status="healthy",
        is_enabled=True,
        config_json=json.dumps(cfg),
        scope_json=json.dumps(req.scope or {}),
        schedule_type=req.schedule_type,
        schedule_time=req.schedule_time,
        bandwidth_limit_kbps=req.bandwidth_limit_kbps,
        delete_policy=req.delete_policy,
        retention_days=req.retention_days,
        encryption_enabled=req.encryption_enabled,
        encryption_salt=salt_hex,
        encryption_key_check=check_hex,
    )
    db.add(new_target)
    db.commit()
    db.refresh(new_target)

    await audit(
        event_type="mirror.target_created",
        target_type="mirror_target",
        target_id=new_target.id,
        details={"name": new_target.name, "target_type": new_target.target_type},
        user_id=current_user.id,
    )

    # Immediately trigger initial scan
    await job_runner.enqueue_job(
        user_id=current_user.id,
        job_type="mirror.scan",
        payload={"target_id": new_target.id, "user_id": current_user.id},
        priority=PRIORITY_MAINTENANCE,
    )

    return _serialize_target(new_target)


@router.get("/{target_id}")
def get_mirror_target_detail(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns detailed target info and up to 50 failed items for inspection."""
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    failed_items = db.query(MirrorItem).filter(
        MirrorItem.target_id == target_id,
        MirrorItem.status == "failed",
    ).limit(50).all()

    return {
        "target": _serialize_target(target),
        "failed_items": [
            {
                "id": it.id,
                "file_id": it.file_id,
                "part_id": it.part_id,
                "object_key": it.object_key,
                "last_error": it.last_error,
                "consecutive_failures": it.consecutive_failures,
            }
            for it in failed_items
        ],
    }


@router.put("/{target_id}")
async def update_mirror_target(
    target_id: str,
    req: MirrorTargetUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Updates target settings, rules, and schedules."""
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    if req.name is not None:
        target.name = req.name
    if req.is_enabled is not None:
        target.is_enabled = req.is_enabled
    if req.schedule_type is not None:
        target.schedule_type = req.schedule_type
    if req.schedule_time is not None:
        target.schedule_time = req.schedule_time
    if req.bandwidth_limit_kbps is not None:
        target.bandwidth_limit_kbps = req.bandwidth_limit_kbps
    if req.delete_policy is not None:
        target.delete_policy = req.delete_policy
    if req.retention_days is not None:
        target.retention_days = req.retention_days
    if req.scope is not None:
        target.scope_json = json.dumps(req.scope)

    if req.config is not None:
        cfg = req.config.copy()
        if target.target_type == "s3" and "secret_key" in cfg:
            raw = cfg.pop("secret_key")
            if raw and not raw.startswith("gAAAAA"):
                cfg["secret_key_encrypted"] = encrypt_session(raw)
        target.config_json = json.dumps(cfg)

    target.updated_at = datetime.now(timezone.utc)
    db.commit()

    return _serialize_target(target)


@router.delete("/{target_id}")
async def delete_mirror_target(
    target_id: str,
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Deletes a mirror target and all tracking items. Does not delete remote mirrored bytes."""
    if current_user.totp_enabled:
        from app.services.totp_service import verify_step_up_token
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required for this action. Please confirm with your authenticator.",
                headers={"X-Step-Up-Required": "true"},
            )

    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    name = target.name
    db.delete(target)
    db.commit()

    await audit(
        event_type="mirror.target_deleted",
        target_type="mirror_target",
        target_id=target_id,
        details={"name": name},
        user_id=current_user.id,
    )

    return {"message": "Mirror target deleted", "target_id": target_id}


@router.post("/{target_id}/test")
async def test_mirror_target(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Tests connectivity, credentials, and write permissions for a target."""
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    inst = instantiate_target(target)
    result = await inst.test_connection()
    return result


@router.post("/{target_id}/sync")
async def sync_mirror_target(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Enqueues scan and copy background jobs for this target."""
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    job_id = await job_runner.enqueue_job(
        user_id=current_user.id,
        job_type="mirror.scan",
        payload={"target_id": target_id, "user_id": current_user.id},
        priority=PRIORITY_MAINTENANCE,
    )

    return {"message": "Mirror sync job queued", "job_id": job_id}


@router.post("/{target_id}/verify")
async def verify_mirror_target(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Triggers verification of all items stored on the mirror target."""
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    job_id = await job_runner.enqueue_job(
        user_id=current_user.id,
        job_type="mirror.verify",
        payload={"target_id": target_id, "user_id": current_user.id},
        priority=PRIORITY_MAINTENANCE,
    )

    return {"message": "Mirror verify job queued", "job_id": job_id}


@router.post("/{target_id}/pause")
def toggle_pause_mirror_target(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Toggles target between paused and active/healthy status."""
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    if target.status == "paused":
        target.status = "healthy"
        target.is_enabled = True
    else:
        target.status = "paused"
        target.is_enabled = False

    db.commit()
    return {"target_id": target.id, "status": target.status, "is_enabled": target.is_enabled}


@router.post("/{target_id}/retry")
async def retry_failed_mirror_items(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Resets failed items to pending and triggers copy job."""
    count = db.query(MirrorItem).filter(
        MirrorItem.target_id == target_id,
        MirrorItem.status == "failed",
    ).update({"status": "pending", "last_error": None})
    db.commit()

    if count > 0:
        await job_runner.enqueue_job(
            user_id=current_user.id,
            job_type="mirror.copy",
            payload={"target_id": target_id, "user_id": current_user.id},
            priority=PRIORITY_MAINTENANCE,
        )

    return {"message": f"Reset {count} failed items to pending and queued copy job.", "reset_count": count}


@router.post("/{target_id}/restore")
async def restore_from_mirror(
    target_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Disaster Recovery endpoint: Restores entire library from this mirror target's manifests.
    """
    target = db.query(MirrorTarget).filter(
        MirrorTarget.id == target_id,
        MirrorTarget.user_id == current_user.id,
    ).first()
    if not target:
        raise HTTPException(status_code=404, detail="Mirror target not found")

    result = await restore_library_from_mirror(target_id=target_id, user_id=current_user.id)
    return result
