"""
Activity Log Router for TeleVault (Feature T1-4).

Endpoints:
- GET    /api/activity                 - Filterable audit trail table (event groups, severity, date range)
- GET    /api/activity/verify          - Cryptographic tamper-evident chain verification
- GET    /api/activity/export          - Export audit logs as CSV or JSON
- POST   /api/activity/suspicious/{id} - 'This wasn't me' report on unrecognized login event
"""

import csv
from datetime import datetime, timezone
import io
import json
import logging
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.audit_log import AuditLog
from app.models.user import User
from app.services.audit import audit, verify_audit_log_chain

logger = logging.getLogger("televault.activity_router")
router = APIRouter(prefix="/activity", tags=["Activity"])

EVENT_GROUPS = {
    "auth": ["auth.login", "auth.logout", "auth.2fa_enabled", "auth.2fa_disabled", "auth.2fa_failed", "auth.2fa_success", "auth.recovery_code_used", "auth.step_up_success", "auth.step_up_failed", "auth.trusted_device_revoked", "auth.suspicious_login_reported"],
    "file": ["file.upload", "file.delete", "file.download", "file.trash", "file.restore", "file.permanent_delete", "file.move", "file.rename"],
    "folder": ["folder.create", "folder.rename", "folder.move", "folder.delete"],
    "security": ["security.password_changed", "security.key_changed", "security.caption_privacy", "security.lock_folder", "security.unlock_folder", "auth.2fa_disabled"],
    "mirror": ["mirror.target_created", "mirror.target_deleted", "mirror.target_updated", "mirror.sync", "mirror.verify", "integrity.repaired_from_mirror"],
    "integrity": ["integrity.check_started", "integrity.problem_detected", "integrity.resolved", "integrity.removed_from_index", "integrity.repaired_from_mirror"],
}


def _humanize_event(event_type: str, target_label: Optional[str], details: Optional[Dict[str, Any]], ua: Optional[str]) -> str:
    """Produces clear, user-facing sentences for audit records."""
    if event_type == "auth.login":
        return f"Signed in from {ua or 'web browser'}"
    if event_type == "auth.2fa_enabled":
        return "Enabled two-factor authentication (TOTP)"
    if event_type == "auth.2fa_disabled":
        return "Disabled two-factor authentication"
    if event_type == "auth.2fa_failed":
        return "Failed two-factor authentication attempt"
    if event_type == "auth.2fa_success":
        return "Successfully verified two-factor authentication"
    if event_type == "auth.recovery_code_used":
        return "Used single-use recovery code to sign in"
    if event_type == "auth.trusted_device_revoked":
        return f"Revoked trusted device '{target_label or 'device'}'"
    if event_type == "auth.step_up_success":
        return "Completed step-up authentication for sensitive action"
    if event_type == "auth.suspicious_login_reported":
        return f"Reported suspicious activity ('This wasn't me') for login event #{target_label or ''}"
    if event_type == "file.delete":
        return f"Deleted file '{target_label or 'item'}'"
    if event_type == "file.permanent_delete":
        return f"Permanently purged file '{target_label or 'item'}'"
    if event_type == "file.upload":
        return f"Uploaded file '{target_label or 'file'}'"
    if event_type == "mirror.target_created":
        return f"Configured mirror target '{target_label or 'target'}'"
    if event_type == "mirror.target_deleted":
        return f"Removed mirror target '{target_label or 'target'}'"
    if event_type == "integrity.repaired_from_mirror":
        return f"Repaired damaged file '{target_label or 'file'}' using redundant mirror"

    return event_type.replace(".", " ").capitalize()


@router.get("")
def list_activity_events(
    group: Optional[str] = Query(None, description="Event group: auth, file, folder, security, mirror, integrity"),
    severity: Optional[str] = Query(None, description="info, notice, warning"),
    limit: int = Query(50, ge=1, le=200),
    cursor: Optional[int] = Query(None, description="Pagination cursor (id less than)"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Returns filterable, cursor-paginated audit trail events for current user.
    """
    query = db.query(AuditLog).filter(AuditLog.user_id == current_user.id)

    if group and group in EVENT_GROUPS:
        query = query.filter(AuditLog.event_type.in_(EVENT_GROUPS[group]))

    if severity:
        query = query.filter(AuditLog.severity == severity)

    if cursor:
        query = query.filter(AuditLog.id < cursor)

    events = query.order_by(AuditLog.id.desc()).limit(limit + 1).all()

    has_more = len(events) > limit
    results = events[:limit]
    next_cursor = results[-1].id if (results and has_more) else None

    return {
        "items": [
            {
                "id": e.id,
                "event_type": e.event_type,
                "severity": e.severity,
                "ip_coarse": e.ip_coarse,
                "user_agent_summary": e.user_agent_summary,
                "target_type": e.target_type,
                "target_id": e.target_id,
                "target_label": e.target_label,
                "result": e.result,
                "details": json.loads(e.details_json) if e.details_json else {},
                "summary": _humanize_event(
                    e.event_type,
                    e.target_label,
                    json.loads(e.details_json) if e.details_json else None,
                    e.user_agent_summary,
                ),
                "human_event": _humanize_event(
                    e.event_type,
                    e.target_label,
                    json.loads(e.details_json) if e.details_json else None,
                    e.user_agent_summary,
                ),
                "created_at": e.created_at.isoformat(),
            }
            for e in results
        ],
        "next_cursor": next_cursor,
        "has_more": has_more,
    }


@router.get("/verify")
def verify_audit_trail_integrity(
    current_user: User = Depends(get_current_user),
):
    """
    Cryptographically verifies the SHA-256 hash chain of the audit trail.
    Ensures zero records have been altered, inserted, or dropped.
    """
    result = verify_audit_log_chain(user_id=current_user.id)
    result["valid"] = result.get("is_valid", False)
    return result


@router.get("/export")
def export_activity_trail(
    format: str = Query("csv", pattern=r"^(csv|json)$"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Exports full audit history for current user as CSV or JSON file download.
    """
    events = db.query(AuditLog).filter(
        AuditLog.user_id == current_user.id
    ).order_by(AuditLog.id.asc()).all()

    if format == "json":
        data = [
            {
                "id": e.id,
                "timestamp": e.created_at.isoformat(),
                "event_type": e.event_type,
                "severity": e.severity,
                "ip_coarse": e.ip_coarse,
                "client": e.user_agent_summary,
                "target_type": e.target_type,
                "target_label": e.target_label,
                "result": e.result,
                "details": json.loads(e.details_json) if e.details_json else {},
                "prev_hash": e.prev_hash,
                "row_hash": e.row_hash,
            }
            for e in events
        ]
        content = json.dumps(data, indent=2)
        return Response(
            content=content,
            media_type="application/json",
            headers={"Content-Disposition": f"attachment; filename=televault_activity_{datetime.now().strftime('%Y%m%d')}.json"},
        )

    # CSV Export
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "Timestamp",
        "Event",
        "Severity",
        "Client",
        "IP",
        "Result",
        "Target",
        "Details",
        "Hash",
    ])

    for e in events:
        writer.writerow([
            e.created_at.isoformat(),
            e.event_type,
            e.severity,
            e.user_agent_summary or "",
            e.ip_coarse or "",
            e.result,
            f"{e.target_type or ''}:{e.target_label or ''}",
            e.details_json or "",
            e.row_hash or "",
        ])

    return Response(
        content=output.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename=televault_activity_{datetime.now().strftime('%Y%m%d')}.csv"},
    )


@router.post("/suspicious/{log_id}")
async def report_suspicious_login(
    log_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    'This wasn't me' trigger on an unfamiliar sign-in event.
    Logs security alert and flags need for session revocation and 2FA review.
    """
    event = db.query(AuditLog).filter(
        AuditLog.id == log_id,
        AuditLog.user_id == current_user.id,
    ).first()
    if not event:
        raise HTTPException(status_code=404, detail="Audit log entry not found.")

    await audit(
        event_type="auth.suspicious_login_reported",
        severity="warning",
        target_type="audit_log",
        target_id=str(log_id),
        target_label=str(log_id),
        details={"reported_event": event.event_type, "reported_ip": event.ip_coarse, "reported_client": event.user_agent_summary},
        user_id=current_user.id,
    )

    return {
        "message": "Suspicious activity reported. We recommend revoking all other active sessions and confirming 2FA is enabled.",
        "log_id": log_id,
        "recommend_revoke_all": True,
    }
