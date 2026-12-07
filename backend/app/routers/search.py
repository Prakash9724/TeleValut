from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Set
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder
from app.models.user import User
from app.services.classifier import CATEGORIES, classify

router = APIRouter(tags=["search"])

_SEARCH_CATEGORY_ALIASES: Dict[str, str] = {
    "all": "all",
    "folders": "folders",
    "folder": "folders",
    "photo": "photo",
    "photos": "photo",
    "image": "photo",
    "images": "photo",
    "video": "video",
    "videos": "video",
    "audio": "audio",
    "doc": "document",
    "docs": "document",
    "document": "document",
    "documents": "document",
    "archive": "archive",
    "archives": "archive",
    "other": "other",
}

_CANONICAL_TO_LEGACY_STATS: Dict[str, str] = {
    "photo": "images",
    "video": "videos",
    "audio": "audio",
    "document": "documents",
    "archive": "archives",
    "other": "other",
}


def normalize_search_filter(raw: Optional[str]) -> str:
    """Normalize a legacy or canonical type/category query parameter."""
    key = (raw or "all").strip().lower()
    if key in _SEARCH_CATEGORY_ALIASES:
        return _SEARCH_CATEGORY_ALIASES[key]
    if key in CATEGORIES:
        return key
    return "all"


def categorize_file_type(mime_type: Optional[str], name: Optional[str]) -> str:
    """Return legacy plural category key backed by the canonical classifier."""
    cat, _ = classify(mime=mime_type, filename=name)
    return _CANONICAL_TO_LEGACY_STATS.get(cat, "other")


def _parse_iso_dt(value: Optional[str], end_of_day: bool = False) -> Optional[datetime]:
    if not value:
        return None
    raw = value.strip()
    if not raw:
        return None
    try:
        if len(raw) == 10 and "-" in raw:
            dt = datetime.fromisoformat(raw).replace(tzinfo=timezone.utc)
            if end_of_day:
                dt = dt + timedelta(days=1) - timedelta(microseconds=1)
            return dt
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _as_utc(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def _build_folder_maps(folders: List[Folder]):
    children_map: Dict[Optional[str], List[str]] = {}
    folder_by_id: Dict[str, Folder] = {}
    for f in folders:
        folder_by_id[f.id] = f
        children_map.setdefault(f.parent_id, []).append(f.id)
    return folder_by_id, children_map


def _get_subtree_ids(root_folder_id: str, children_map: Dict[Optional[str], List[str]]) -> Set[str]:
    visited: Set[str] = set()
    queue: List[str] = [root_folder_id]
    while queue:
        curr = queue.pop(0)
        if curr in visited:
            continue
        visited.add(curr)
        for child_id in children_map.get(curr, []):
            if child_id not in visited:
                queue.append(child_id)
    return visited


def _build_folder_path(folder_id: Optional[str], folder_by_id: Dict[str, Folder]) -> str:
    if not folder_id:
        return "My Drive"
    parts: List[str] = []
    seen: Set[str] = set()
    curr = folder_id
    while curr and curr in folder_by_id and curr not in seen:
        seen.add(curr)
        f = folder_by_id[curr]
        parts.append(f.name)
        curr = f.parent_id
    parts.reverse()
    return "My Drive / " + " / ".join(parts) if parts else "My Drive"


@router.get("/search")
def search_drive(
    q: str = Query("", max_length=200),
    type: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    subtype: Optional[str] = Query(None),
    date_from: Optional[str] = Query(None, alias="from"),
    date_to: Optional[str] = Query(None, alias="to"),
    min_size: Optional[int] = Query(None, ge=0),
    max_size: Optional[int] = Query(None, ge=0),
    folder_id: Optional[str] = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Global and subtree search across user's non-locked, non-trashed files and folders."""
    q_clean = (q or "").strip()
    q_lower = q_clean.lower()
    cat_filter = normalize_search_filter(category if category is not None else type)
    subtype_filter = subtype.strip().lower() if subtype and subtype.strip() and subtype.strip().lower() != "all" else None
    dt_from = _parse_iso_dt(date_from, end_of_day=False)
    dt_to = _parse_iso_dt(date_to, end_of_day=True)

    all_folders = (
        db.query(Folder)
        .filter(
            Folder.user_id == current_user.id,
            Folder.deleted_at == None,
            Folder.is_locked == False,
        )
        .all()
    )
    folder_by_id, children_map = _build_folder_maps(all_folders)

    subtree_ids: Optional[Set[str]] = None
    if folder_id and folder_id not in ("root", "all"):
        if folder_id not in folder_by_id:
            return {"query": q_clean, "results": [], "files": [], "folders": [], "total": 0}
        subtree_ids = _get_subtree_ids(folder_id, children_map)

    matched_folders: List[Dict[str, Any]] = []
    include_folders = (
        cat_filter in ("all", "folders")
        and subtype_filter is None
        and min_size is None
        and max_size is None
    )
    if include_folders:
        for f in all_folders:
            if subtree_ids is not None:
                if f.id == folder_id or f.id not in subtree_ids:
                    continue
            if q_lower and q_lower not in f.name.lower():
                continue
            created = _as_utc(f.created_at)
            if dt_from and created and created < dt_from:
                continue
            if dt_to and created and created > dt_to:
                continue
            matched_folders.append({
                "id": f.id,
                "name": f.name,
                "is_folder": True,
                "parent_id": f.parent_id,
                "folder_id": f.parent_id,
                "folder_path": _build_folder_path(f.parent_id, folder_by_id),
                "is_favorite": bool(getattr(f, "is_favorite", False)),
                "created_at": f.created_at.isoformat() if f.created_at else None,
                "updated_at": f.updated_at.isoformat() if f.updated_at else None,
            })
        matched_folders.sort(key=lambda item: item["name"].lower())

    matched_files: List[Dict[str, Any]] = []
    if cat_filter != "folders":
        query = db.query(FileModel).filter(
            FileModel.user_id == current_user.id,
            FileModel.deleted_at == None,
            FileModel.is_locked == False,
        )
        if q_clean:
            query = query.filter(FileModel.name.ilike(f"%{q_clean}%"))
        if subtree_ids is not None:
            query = query.filter(FileModel.folder_id.in_(subtree_ids))
        if min_size is not None:
            query = query.filter(FileModel.size >= min_size)
        if max_size is not None:
            query = query.filter(FileModel.size <= max_size)
        if cat_filter not in ("all", "folders"):
            query = query.filter(FileModel.category == cat_filter)
        if subtype_filter is not None:
            query = query.filter(FileModel.subtype == subtype_filter)

        candidates = query.order_by(FileModel.updated_at.desc()).all()
        for f in candidates:
            created = _as_utc(f.created_at)
            if dt_from and created and created < dt_from:
                continue
            if dt_to and created and created > dt_to:
                continue
            f_cat = f.category or classify(mime=f.mime_type, filename=f.name)[0]
            f_sub = f.subtype or classify(mime=f.mime_type, filename=f.name)[1]
            matched_files.append({
                "id": f.id,
                "name": f.name,
                "is_folder": False,
                "size": f.size,
                "mime_type": f.mime_type,
                "category": f_cat,
                "subtype": f_sub,
                "folder_id": f.folder_id,
                "folder_path": _build_folder_path(f.folder_id, folder_by_id),
                "sha256": f.sha256,
                "has_thumbnail": f.has_thumbnail,
                "thumbnail_ready": f.thumbnail_status == "ready",
                "thumbnail_status": f.thumbnail_status,
                "width": f.width,
                "height": f.height,
                "duration_seconds": f.duration_seconds,
                "is_favorite": bool(getattr(f, "is_favorite", False)),
                "created_at": f.created_at.isoformat() if f.created_at else None,
                "updated_at": f.updated_at.isoformat() if f.updated_at else None,
            })

    combined = matched_folders + matched_files
    total = len(combined)
    paged_results = combined[skip : skip + limit]
    paged_folders = [r for r in paged_results if r["is_folder"]]
    paged_files = [r for r in paged_results if not r["is_folder"]]

    return {
        "query": q_clean,
        "results": paged_results,
        "folders": paged_folders,
        "files": paged_files,
        "total": total,
    }
