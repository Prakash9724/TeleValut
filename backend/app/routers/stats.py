from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder
from app.models.user import User
from app.routers.search import _CANONICAL_TO_LEGACY_STATS, _as_utc
from app.services.classifier import classify

router = APIRouter(prefix="/stats", tags=["stats"])


@router.get("/storage")
def get_storage_stats(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Computes server-side storage breakdown, largest files, duplicates, and old items."""
    files = (
        db.query(FileModel)
        .filter(
            FileModel.user_id == current_user.id,
            FileModel.deleted_at == None,
            FileModel.is_locked == False,
        )
        .all()
    )

    folders_count = (
        db.query(Folder)
        .filter(
            Folder.user_id == current_user.id,
            Folder.deleted_at == None,
            Folder.is_locked == False,
        )
        .count()
    )

    categories: Dict[str, Dict[str, int]] = {
        "images": {"bytes": 0, "count": 0},
        "videos": {"bytes": 0, "count": 0},
        "audio": {"bytes": 0, "count": 0},
        "documents": {"bytes": 0, "count": 0},
        "archives": {"bytes": 0, "count": 0},
        "other": {"bytes": 0, "count": 0},
    }

    total_bytes = 0
    sha_groups: Dict[str, List[FileModel]] = defaultdict(list)
    now = datetime.now(timezone.utc)
    one_year_ago = now - timedelta(days=365)
    old_threshold_bytes = 50 * 1024 * 1024
    old_items: List[Dict[str, Any]] = []

    for f in files:
        size = int(f.size or 0)
        total_bytes += size
        canon_cat = (
            f.category
            if (f.category and not (f.category == "other" and (f.subtype or "other") == "other"))
            else classify(mime=f.mime_type, filename=f.name)[0]
        )
        cat = _CANONICAL_TO_LEGACY_STATS.get(canon_cat, "other")
        categories[cat]["bytes"] += size
        categories[cat]["count"] += 1

        if f.sha256:
            sha_groups[f.sha256].append(f)

        created = _as_utc(f.created_at)
        if created and created < one_year_ago and size >= old_threshold_bytes:
            old_items.append({
                "id": f.id,
                "name": f.name,
                "size": size,
                "mime_type": f.mime_type,
                "folder_id": f.folder_id,
                "created_at": f.created_at.isoformat() if f.created_at else None,
            })

    sorted_by_size = sorted(files, key=lambda x: x.size or 0, reverse=True)
    largest_files = [
        {
            "id": f.id,
            "name": f.name,
            "size": f.size,
            "mime_type": f.mime_type,
            "folder_id": f.folder_id,
            "has_thumbnail": f.has_thumbnail,
            "thumbnail_ready": f.thumbnail_status == "ready",
            "thumbnail_status": f.thumbnail_status,
            "created_at": f.created_at.isoformat() if f.created_at else None,
            "updated_at": f.updated_at.isoformat() if f.updated_at else None,
        }
        for f in sorted_by_size[:20]
    ]

    duplicates = []
    for sha, group in sha_groups.items():
        if len(group) > 1:
            unit_size = group[0].size or 0
            duplicates.append({
                "sha256": sha,
                "count": len(group),
                "size": unit_size,
                "wasted_bytes": unit_size * (len(group) - 1),
                "files": [
                    {
                        "id": f.id,
                        "name": f.name,
                        "size": f.size,
                        "mime_type": f.mime_type,
                        "folder_id": f.folder_id,
                        "created_at": f.created_at.isoformat() if f.created_at else None,
                    }
                    for f in group
                ],
            })
    duplicates.sort(key=lambda d: d["wasted_bytes"], reverse=True)
    old_items.sort(key=lambda x: x["size"], reverse=True)

    return {
        "total_bytes": total_bytes,
        "files_count": len(files),
        "folders_count": folders_count,
        "categories": categories,
        "largest_files": largest_files,
        "duplicates": duplicates[:50],
        "old_items": old_items[:20],
        "updated_at": now.isoformat(),
    }
