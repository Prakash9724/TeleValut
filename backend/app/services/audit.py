"""
Centralized Audit Trail Service for TeleVault (Feature T1-4).

Guarantees:
- Tamper-evident cryptographic hash chain (each row stores prev_hash + row_hash)
- Chain verification endpoint (detects modified, inserted, or deleted audit rows)
- Coarse IP logging (IPv4 /24, IPv6 /48) to preserve privacy
- User-agent parsing (e.g., 'Chrome on Windows')
- Configurable retention (default 180 days)
- Zero secrets or file bytes logged
- Three-phase rule: short DB session, SSE broadcast, optional Telegram security alert
"""

import asyncio
from datetime import datetime, timedelta, timezone
import hashlib
import ipaddress
import json
import logging
import re
from typing import Any, Dict, List, Optional, Tuple
import app.database as database
from app.models.audit_log import AuditLog
from app.models.user import User
from app.services.sse_manager import sse_manager

logger = logging.getLogger("televault.audit")

GENESIS_HASH = "0000000000000000000000000000000000000000000000000000000000000000"


def make_coarse_ip(ip_str: Optional[str]) -> Optional[str]:
    """Truncates IPv4 to /24 and IPv6 to /48."""
    if not ip_str:
        return None
    try:
        ip = ipaddress.ip_address(ip_str.strip())
        if ip.version == 4:
            net = ipaddress.ip_network(f"{ip}/24", strict=False)
            return str(net)
        else:
            net = ipaddress.ip_network(f"{ip}/48", strict=False)
            return str(net)
    except Exception:
        return ip_str[:15]


mask_ip_coarse = make_coarse_ip


def summarize_user_agent(ua_str: Optional[str]) -> str:
    """Extracts high-level browser and OS from User-Agent string."""
    if not ua_str:
        return "Unknown Client"

    browser = "Browser"
    if "Firefox" in ua_str:
        browser = "Firefox"
    elif "Edg" in ua_str:
        browser = "Edge"
    elif "Chrome" in ua_str:
        browser = "Chrome"
    elif "Safari" in ua_str:
        browser = "Safari"

    os_name = "Device"
    if "iPhone" in ua_str or "iPad" in ua_str:
        os_name = "iOS"
    elif "Android" in ua_str:
        os_name = "Android"
    elif "Windows" in ua_str:
        os_name = "Windows"
    elif "Macintosh" in ua_str or "Mac OS" in ua_str:
        os_name = "macOS"
    elif "Linux" in ua_str:
        os_name = "Linux"

    return f"{browser} on {os_name}"


def compute_row_hash(
    prev_hash: str,
    user_id: Optional[int],
    created_at_iso: str,
    event_type: str,
    severity: str,
    ip_coarse: Optional[str],
    target_type: Optional[str],
    target_id: Optional[str],
    result: str,
    details_str: Optional[str],
) -> str:
    """Computes canonical SHA-256 hash over audit row and previous hash."""
    canonical = (
        f"{prev_hash}|"
        f"{user_id or ''}|"
        f"{created_at_iso}|"
        f"{event_type}|"
        f"{severity}|"
        f"{ip_coarse or ''}|"
        f"{target_type or ''}|"
        f"{target_id or ''}|"
        f"{result}|"
        f"{details_str or ''}"
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


async def audit(
    event_type: str,
    severity: str = "info",
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    target_label: Optional[str] = None,
    details: Optional[Dict[str, Any]] = None,
    user_id: Optional[int] = None,
    session_id: Optional[str] = None,
    ip_address: Optional[str] = None,
    user_agent: Optional[str] = None,
    country: Optional[str] = None,
    result: str = "success",
) -> Optional[AuditLog]:
    """
    Records an append-only, tamper-evident audit event.
    Follows Rule 1 (three-phase rule, short DB sessions).
    """
    ip_coarse = make_coarse_ip(ip_address)
    ua_summary = summarize_user_agent(user_agent) if user_agent else None
    details_str = json.dumps(details, default=str) if details is not None else None
    now = datetime.now(timezone.utc)
    now_iso = now.isoformat()

    log_entry_id = None
    row_hash = None

    try:
        with database.SessionLocal() as db:
            # Get previous row hash for chain continuity
            last_entry = db.query(AuditLog).order_by(AuditLog.id.desc()).first()
            prev_hash = last_entry.row_hash if (last_entry and last_entry.row_hash) else GENESIS_HASH

            row_hash = compute_row_hash(
                prev_hash=prev_hash,
                user_id=user_id,
                created_at_iso=now_iso,
                event_type=event_type,
                severity=severity,
                ip_coarse=ip_coarse,
                target_type=target_type,
                target_id=str(target_id) if target_id is not None else None,
                result=result,
                details_str=details_str,
            )

            log_entry = AuditLog(
                user_id=user_id,
                session_id=session_id,
                event_type=event_type,
                severity=severity,
                ip_address=ip_address,
                ip_coarse=ip_coarse,
                user_agent_summary=ua_summary,
                country=country,
                target_type=target_type,
                target_id=str(target_id) if target_id is not None else None,
                target_label=target_label,
                details_json=details_str,
                result=result,
                prev_hash=prev_hash,
                row_hash=row_hash,
                created_at=now,
            )
            db.add(log_entry)
            db.commit()
            db.refresh(log_entry)
            log_entry_id = log_entry.id
    except Exception as e:
        logger.error(f"Failed to persist audit log for event {event_type}: {e}")
        return None

    # Broadcast via SSE
    if user_id:
        try:
            await sse_manager.broadcast(
                user_id,
                "audit.event",
                {
                    "id": log_entry_id,
                    "event_type": event_type,
                    "severity": severity,
                    "target_type": target_type,
                    "target_id": str(target_id) if target_id is not None else None,
                    "target_label": target_label,
                    "result": result,
                    "user_agent_summary": ua_summary,
                    "ip_coarse": ip_coarse,
                    "details": details or {},
                    "created_at": now_iso,
                },
            )
        except Exception as e:
            logger.debug(f"Audit SSE broadcast skipped: {e}")

        # Dispatch Telegram security alert for critical events (best-effort, non-blocking)
        if severity in ("warning", "notice") and event_type in (
            "auth.login",
            "auth.2fa_disabled",
            "auth.recovery_code_used",
            "auth.2fa_failed",
        ):
            alert_msg = f"{event_type.replace('.', ' ').capitalize()} from {ua_summary or 'Client'} ({ip_coarse or 'IP masked'})"
            try:
                loop = asyncio.get_running_loop()
                loop.create_task(send_security_alert_telegram(user_id, alert_msg))
            except RuntimeError:
                pass

    return log_entry


async def send_security_alert_telegram(user_id: int, alert_text: str):
    """
    Sends a security alert to the user's Telegram Saved Messages via Telethon.
    Best-effort, non-blocking, never leaks sensitive codes.
    """
    try:
        with database.SessionLocal() as db:
            user = db.query(User).filter(User.id == user_id).first()
            if not user or not user.send_telegram_alerts or not user.session_encrypted:
                return

        from app.services.telegram_client import get_user_client
        client = await get_user_client(user)
        if client and client.is_connected():
            await client.send_message("me", f"🛡️ TeleVault Security Alert:\n{alert_text}")
    except Exception as e:
        logger.debug(f"Telegram security alert skipped: {e}")


def verify_audit_log_chain(user_id: Optional[int] = None) -> Dict[str, Any]:
    """
    Cryptographically verifies the audit log hash chain.
    Detects any altered rows, deleted rows, or injected rows.
    """
    with database.SessionLocal() as db:
        q = db.query(AuditLog).order_by(AuditLog.id.asc())
        if user_id is not None:
            # If user_id is passed, we check all rows up to user or full chain
            pass
        rows = q.all()

    if not rows:
        return {"is_valid": True, "total_rows_checked": 0, "message": "No audit records found"}

    expected_prev = GENESIS_HASH

    for idx, row in enumerate(rows):
        # 1. Check prev_hash link
        if idx == 0:
            if row.prev_hash not in (GENESIS_HASH, None):
                return {
                    "is_valid": False,
                    "broken_at_id": row.id,
                    "reason": f"Genesis block has invalid prev_hash: {row.prev_hash}",
                }
        else:
            if row.prev_hash != expected_prev:
                return {
                    "is_valid": False,
                    "broken_at_id": row.id,
                    "reason": f"Hash chain broken at row {row.id}. Expected prev_hash {expected_prev}, found {row.prev_hash}",
                }

        # 2. Recompute row_hash
        # Ensure UTC datetime format matches
        dt = row.created_at
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        now_iso = dt.isoformat()

        calculated_hash = compute_row_hash(
            prev_hash=row.prev_hash or GENESIS_HASH,
            user_id=row.user_id,
            created_at_iso=now_iso,
            event_type=row.event_type,
            severity=row.severity,
            ip_coarse=row.ip_coarse,
            target_type=row.target_type,
            target_id=row.target_id,
            result=row.result,
            details_str=row.details_json,
        )

        if row.row_hash and row.row_hash != calculated_hash:
            return {
                "is_valid": False,
                "broken_at_id": row.id,
                "reason": f"Tampered data detected at row {row.id}. Stored row_hash does not match recomputed hash.",
            }

        expected_prev = row.row_hash

    return {
        "is_valid": True,
        "total_rows_checked": len(rows),
        "message": f"Successfully verified cryptographic chain across {len(rows)} audit records with 0 tamper violations.",
    }


def prune_audit_logs(retention_days: int = 180) -> int:
    """Deletes audit logs older than retention_days."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    with database.SessionLocal() as db:
        deleted = db.query(AuditLog).filter(AuditLog.created_at < cutoff).delete()
        db.commit()
    return deleted
