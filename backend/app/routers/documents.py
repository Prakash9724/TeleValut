import base64
from datetime import datetime, timedelta, timezone
import json
from typing import Any, Dict, List, Optional, Set
from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, asc, desc, func, or_
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.file_part import FilePart
from app.models.folder import Folder
from app.models.share_link import ShareLink
from app.models.user import User
from app.schemas.file import FileListItem, FileListResponse
from app.services.metadata_cache import metadata_cache

router = APIRouter(tags=["documents"])

DOC_CHIP_KEYS = (
    "all",
    "pdf",
    "word",
    "excel",
    "powerpoint",
    "text",
    "code",
    "text_code",
    "ebook",
    "archive",
    "audio",
    "other",
)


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


def _encode_cursor(offset: int) -> str:
    payload = json.dumps({"o": offset}).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii")


def _decode_cursor(cursor: Optional[str]) -> int:
    if not cursor:
        return 0
    try:
        raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
        obj = json.loads(raw)
        offset = int(obj.get("o", 0))
        return max(0, offset)
    except Exception:
        try:
            return max(0, int(cursor))
        except Exception:
            return 0


def _apply_subtype_filter(query, subtype_param: Optional[str]):
    if not subtype_param:
        return query
    sub = subtype_param.strip().lower()
    if not sub or sub == "all":
        return query
    if sub in ("text_code", "text,code", "text+code"):
        return query.filter(FileModel.category == "document", FileModel.subtype.in_(["text", "code"]))
    if sub in ("archive", "archives"):
        return query.filter(FileModel.category == "archive")
    if sub == "apk":
        return query.filter(FileModel.category == "archive", FileModel.subtype == "apk")
    if sub == "audio":
        return query.filter(FileModel.category == "audio")
    if sub == "other":
        return query.filter(
            or_(
                FileModel.category == "other",
                and_(FileModel.category == "document", FileModel.subtype == "other"),
            )
        )
    if sub in ("pdf", "word", "excel", "powerpoint", "text", "ebook", "code"):
        return query.filter(FileModel.category == "document", FileModel.subtype == sub)
    return query.filter(FileModel.subtype == sub)


def _compute_subtype_counts(base_query) -> Dict[str, int]:
    counts: Dict[str, int] = {k: 0 for k in DOC_CHIP_KEYS}
    rows = (
        base_query.with_entities(FileModel.category, FileModel.subtype, func.count(FileModel.id))
        .group_by(FileModel.category, FileModel.subtype)
        .all()
    )
    for cat, sub, cnt in rows:
        n = int(cnt or 0)
        counts["all"] += n
        if cat == "archive":
            counts["archive"] += n
        elif cat == "audio":
            counts["audio"] += n
        elif cat == "document":
            if sub in ("pdf", "word", "excel", "powerpoint", "ebook"):
                counts[sub] += n
            elif sub in ("text", "code"):
                counts[sub] += n
                counts["text_code"] += n
            else:
                counts["other"] += n
        else:
            counts["other"] += n
    return counts


def _build_folder_path_map(db: Session, user_id: int) -> Dict[str, str]:
    folders = (
        db.query(Folder.id, Folder.name, Folder.parent_id)
        .filter(Folder.user_id == user_id, Folder.deleted_at == None, Folder.is_locked == False)
        .all()
    )
    by_id = {fid: (name, pid) for fid, name, pid in folders}
    cache: Dict[str, str] = {}

    def _resolve(fid: Optional[str]) -> str:
        if not fid:
            return "My Drive"
        if fid in cache:
            return cache[fid]
        parts: List[str] = []
        seen: Set[str] = set()
        curr = fid
        while curr and curr in by_id and curr not in seen:
            seen.add(curr)
            name, pid = by_id[curr]
            parts.append(name)
            curr = pid
        parts.reverse()
        path = "My Drive / " + " / ".join(parts) if parts else "My Drive"
        cache[fid] = path
        return path

    for fid in list(by_id.keys()):
        _resolve(fid)
    return cache


def _non_media_base_query(db: Session, user_id: int):
    return db.query(FileModel).filter(
        FileModel.user_id == user_id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
        ~FileModel.category.in_(["photo", "video"]),
    )


@router.get("/documents/counts")
def get_document_counts(
    folder_id: Optional[str] = Query(None, description="Optional folder ID or 'root'"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Returns counts for every document/non-media chip using canonical category & subtype."""
    q = _non_media_base_query(db, current_user.id)
    if folder_id is not None:
        if folder_id.strip() in ("root", ""):
            q = q.filter(FileModel.folder_id == None)
        elif folder_id.strip() != "all":
            q = q.filter(FileModel.folder_id == folder_id.strip())
    counts = _compute_subtype_counts(q)
    return {"counts": counts, "total": counts["all"]}


@router.get("/documents", response_model=FileListResponse)
def list_documents(
    subtype: Optional[str] = Query(
        None,
        description="pdf|word|excel|powerpoint|text|code|text_code|ebook|archive|audio|other|all",
    ),
    q: Optional[str] = Query(None, description="Search by filename, mime type, or subtype"),
    sort: str = Query("modified", description="name|modified|size|type"),
    order: str = Query("desc", description="asc|desc"),
    min_size: Optional[int] = Query(None, ge=0),
    max_size: Optional[int] = Query(None, ge=0),
    date_from: Optional[str] = Query(None, alias="from"),
    date_to: Optional[str] = Query(None, alias="to"),
    folder_id: Optional[str] = Query(None),
    favourites: bool = Query(False),
    favorites: bool = Query(False),
    cursor: Optional[str] = Query(None),
    limit: int = Query(60, ge=1, le=200),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """
    Lists non-media files (document, archive, audio, other) with canonical subtype
    filtering, server-side sorting, filter facets, cursor pagination, folder paths,
    share status, and part counts.
    """
    fav_only = bool(favourites or favorites)
    sort_key = (sort or "modified").strip().lower()
    order_key = "asc" if (order or "desc").strip().lower() == "asc" else "desc"
    clean_sub = subtype.strip().lower() if subtype and subtype.strip() else "all"
    clean_q = q.strip() if q else ""
    offset = _decode_cursor(cursor)

    cache_key = (
        f"u:{current_user.id}:docs:{clean_sub}:{clean_q}:{sort_key}:{order_key}:"
        f"{min_size}:{max_size}:{date_from}:{date_to}:{folder_id}:{fav_only}:{offset}:{limit}"
    )
    cached = metadata_cache.get(cache_key)
    if cached:
        return cached

    base_q = _non_media_base_query(db, current_user.id)
    if folder_id is not None and folder_id.strip() != "all":
        if folder_id.strip() in ("root", ""):
            base_q = base_q.filter(FileModel.folder_id == None)
        else:
            base_q = base_q.filter(FileModel.folder_id == folder_id.strip())

    # Counts reflect the active folder scope before subtype narrowing
    subtype_counts = _compute_subtype_counts(base_q)

    query = _apply_subtype_filter(base_q, clean_sub)

    if clean_q:
        like_pat = f"%{clean_q}%"
        query = query.filter(
            or_(
                FileModel.name.ilike(like_pat),
                FileModel.mime_type.ilike(like_pat),
                FileModel.subtype.ilike(like_pat),
            )
        )
    if min_size is not None:
        query = query.filter(FileModel.size >= min_size)
    if max_size is not None:
        query = query.filter(FileModel.size <= max_size)

    date_col = func.coalesce(FileModel.updated_at, FileModel.created_at)
    dt_from = _parse_iso_dt(date_from, end_of_day=False)
    dt_to = _parse_iso_dt(date_to, end_of_day=True)
    if dt_from:
        query = query.filter(date_col >= dt_from)
    if dt_to:
        query = query.filter(date_col <= dt_to)
    if fav_only:
        query = query.filter(FileModel.is_favorite == True)

    total = query.count()

    if sort_key == "name":
        primary_col = func.lower(FileModel.name)
    elif sort_key == "size":
        primary_col = FileModel.size
    elif sort_key == "type":
        primary_col = FileModel.subtype
    else:
        primary_col = date_col

    order_expr = asc(primary_col) if order_key == "asc" else desc(primary_col)
    tie_breaker = asc(FileModel.id) if order_key == "asc" else desc(FileModel.id)

    rows = query.order_by(order_expr, tie_breaker).offset(offset).limit(limit).all()

    file_ids = [r.id for r in rows]
    folder_paths = _build_folder_path_map(db, current_user.id) if rows else {}

    shared_ids: Set[str] = set()
    parts_by_file: Dict[str, int] = {}
    if file_ids:
        now = datetime.now(timezone.utc)
        share_rows = (
            db.query(ShareLink.file_id, ShareLink.expires_at)
            .filter(
                ShareLink.user_id == current_user.id,
                ShareLink.file_id.in_(file_ids),
                ShareLink.is_revoked == False,
            )
            .all()
        )
        for fid, exp in share_rows:
            if not fid:
                continue
            if exp is None:
                shared_ids.add(fid)
            else:
                exp_utc = exp.replace(tzinfo=timezone.utc) if exp.tzinfo is None else exp.astimezone(timezone.utc)
                if exp_utc > now:
                    shared_ids.add(fid)

        part_rows = (
            db.query(FilePart.file_id, func.count(FilePart.id))
            .filter(FilePart.file_id.in_(file_ids))
            .group_by(FilePart.file_id)
            .all()
        )
        for fid, cnt in part_rows:
            parts_by_file[fid] = int(cnt or 1)

    items: List[FileListItem] = []
    for r in rows:
        item = FileListItem.model_validate(r)
        item.folder_path = folder_paths.get(r.folder_id, "My Drive") if r.folder_id else "My Drive"
        item.is_shared = r.id in shared_ids
        item.parts_count = parts_by_file.get(r.id, 1)
        items.append(item)

    next_offset = offset + len(rows)
    has_more = next_offset < total and len(rows) == limit
    next_cursor = _encode_cursor(next_offset) if has_more else None

    response = FileListResponse(
        files=items,
        total=total,
        next_cursor=next_cursor,
        has_more=has_more,
        subtype_counts=subtype_counts,
    )
    metadata_cache.set(cache_key, response, ttl=3.0)
    return response
