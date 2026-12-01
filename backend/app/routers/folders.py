from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.schemas.file import FileListItem, FileResponse
from app.schemas.folder import (
    BreadcrumbItem,
    FolderCreate,
    FolderDetailResponse,
    FolderResponse,
    FolderUpdate,
)
from app.services.metadata_cache import metadata_cache
from app.services.folder_log import log_folder_event
from app.services.vault_checkpoint import schedule_auto_checkpoint
from app.services.audit import audit

router = APIRouter(prefix="/folders", tags=["folders"])


def _build_folder_responses(folders: List[FolderModel], db: Session) -> List[FolderResponse]:
    """
    Batch-aggregates subfolder and file counts in 2 SQL queries to eliminate N+1 latency.
    """
    if not folders:
        return []

    folder_ids = [f.id for f in folders]

    # Batch count subfolders: SELECT parent_id, count(id) FROM folders WHERE parent_id IN (...) GROUP BY parent_id
    sub_counts = dict(
        db.query(FolderModel.parent_id, func.count(FolderModel.id))
        .filter(FolderModel.parent_id.in_(folder_ids), FolderModel.deleted_at == None)
        .group_by(FolderModel.parent_id)
        .all()
    )

    # Batch count files: SELECT folder_id, count(id) FROM files WHERE folder_id IN (...) GROUP BY folder_id
    file_counts = dict(
        db.query(FileModel.folder_id, func.count(FileModel.id))
        .filter(FileModel.folder_id.in_(folder_ids), FileModel.deleted_at == None)
        .group_by(FileModel.folder_id)
        .all()
    )

    return [
        FolderResponse(
            id=f.id,
            name=f.name,
            parent_id=f.parent_id,
            created_at=f.created_at,
            updated_at=f.updated_at,
            is_favorite=getattr(f, "is_favorite", False),
            subfolders_count=sub_counts.get(f.id, 0),
            files_count=file_counts.get(f.id, 0)
        )
        for f in folders
    ]


def _build_folder_response(folder: FolderModel, db: Session) -> FolderResponse:
    res = _build_folder_responses([folder], db)
    return res[0]


def _get_breadcrumbs(folder: Optional[FolderModel], db: Session) -> List[BreadcrumbItem]:
    crumbs = [BreadcrumbItem(id=None, name="Home")]
    if not folder:
        return crumbs

    curr = folder
    chain = []
    # Traverse ancestors with loop limit to prevent cycles
    visited = set()
    while curr and curr.id not in visited:
        visited.add(curr.id)
        chain.append(BreadcrumbItem(id=curr.id, name=curr.name))
        if curr.parent_id:
            curr = db.query(FolderModel).filter(
                FolderModel.id == curr.parent_id,
                FolderModel.deleted_at == None
            ).first()
        else:
            curr = None

    chain.reverse()
    crumbs.extend(chain)
    return crumbs


def _soft_delete_folder_recursive(folder: FolderModel, now: datetime, db: Session):
    folder.deleted_at = now
    # Soft delete all direct files
    db.query(FileModel).filter(
        FileModel.folder_id == folder.id,
        FileModel.deleted_at == None
    ).update({FileModel.deleted_at: now}, synchronize_session=False)

    # Soft delete child folders
    children = db.query(FolderModel).filter(
        FolderModel.parent_id == folder.id,
        FolderModel.deleted_at == None
    ).all()
    for child in children:
        _soft_delete_folder_recursive(child, now, db)


def _check_circular_reference(folder_id: str, target_parent_id: Optional[str], db: Session) -> bool:
    """Returns True if moving folder_id into target_parent_id would create a circular loop."""
    if not target_parent_id:
        return False
    if folder_id == target_parent_id:
        return True

    curr = db.query(FolderModel).filter(FolderModel.id == target_parent_id).first()
    while curr:
        if curr.id == folder_id:
            return True
        if curr.parent_id:
            curr = db.query(FolderModel).filter(FolderModel.id == curr.parent_id).first()
        else:
            curr = None
    return False


@router.post("", response_model=FolderResponse, status_code=status.HTTP_201_CREATED)
async def create_folder(
    req: FolderCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Creates a new folder under root or a parent folder."""
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Folder name cannot be empty")

    if req.parent_id:
        parent = db.query(FolderModel).filter(
            FolderModel.id == req.parent_id,
            FolderModel.user_id == current_user.id,
            FolderModel.deleted_at == None
        ).first()
        if not parent:
            raise HTTPException(status_code=404, detail="Parent folder not found")

    folder = FolderModel(
        user_id=current_user.id,
        parent_id=req.parent_id,
        name=name
    )
    db.add(folder)
    db.commit()
    db.refresh(folder)
    metadata_cache.invalidate_user(current_user.id)

    # Post TV1F folder event log & schedule 30s debounced auto-checkpoint
    await log_folder_event(current_user.id, "create", folder.id, name=folder.name, parent_id=folder.parent_id)
    await schedule_auto_checkpoint(current_user.id, reason="folder_create", delay_seconds=30)
    await audit("folder.create", "folder", folder.id, {"name": folder.name}, current_user.id)

    return _build_folder_response(folder, db)


@router.get("", response_model=List[FolderResponse])
async def list_folders(
    parent_id: Optional[str] = Query(None, description="Pass folder ID or leave empty for root folders"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Lists folders for the current user in batch without N+1 queries with 3s read-through cache."""
    cache_key = f"u:{current_user.id}:folders:{parent_id}"
    cached = metadata_cache.get(cache_key)
    if cached:
        return cached

    query = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at == None,
        FolderModel.is_locked == False,
    )

    if parent_id is not None:
        query = query.filter(FolderModel.parent_id == parent_id)
    else:
        query = query.filter(FolderModel.parent_id == None)

    folders = query.order_by(FolderModel.name.asc()).all()
    res = _build_folder_responses(folders, db)
    metadata_cache.set(cache_key, res, ttl=3.0)
    return res


@router.get("/{folder_id}", response_model=FolderDetailResponse)
async def get_folder_contents(
    folder_id: str,
    cursor: Optional[str] = Query(None, description="Cursor timestamp for keyset pagination"),
    limit: int = Query(60, description="Page limit for files"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """
    Returns folder details, breadcrumbs, subfolders, and first page of files in one single request.
    Uses composite index and keyset cursor pagination.
    """
    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at == None
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    if folder.is_locked:
        raise HTTPException(status_code=403, detail="Folder is locked. Access via locked vault.")

    breadcrumbs = _get_breadcrumbs(folder, db)

    subfolders = db.query(FolderModel).filter(
        FolderModel.parent_id == folder.id,
        FolderModel.deleted_at == None,
        FolderModel.is_locked == False,
    ).order_by(FolderModel.name.asc()).all()

    file_query = db.query(FileModel).filter(
        FileModel.folder_id == folder.id,
        FileModel.deleted_at == None,
        FileModel.is_locked == False,
    )

    total_files = file_query.count()

    if cursor:
        try:
            cursor_dt = datetime.fromisoformat(cursor.replace("Z", "+00:00"))
            file_query = file_query.filter(FileModel.created_at < cursor_dt)
        except Exception:
            pass

    files = file_query.order_by(FileModel.created_at.desc()).limit(limit).all()

    has_more = len(files) == limit
    next_cursor = files[-1].created_at.isoformat() if has_more else None

    return FolderDetailResponse(
        folder=_build_folder_response(folder, db),
        breadcrumbs=breadcrumbs,
        subfolders=_build_folder_responses(subfolders, db),
        files=[FileResponse.model_validate(f) for f in files],
        total_files=total_files,
        next_cursor=next_cursor,
        has_more=has_more
    )


@router.patch("/{folder_id}", response_model=FolderResponse)
async def update_folder(
    folder_id: str,
    req: FolderUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Renames or moves a folder."""
    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at == None
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    old_name = folder.name
    old_parent = folder.parent_id
    renamed = False
    moved = False

    if req.name is not None:
        name = req.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="Folder name cannot be empty")
        if name != old_name:
            folder.name = name
            renamed = True

    if req.parent_id is not None:
        target_parent = None if req.parent_id in ["", "root"] else req.parent_id
        if target_parent:
            parent = db.query(FolderModel).filter(
                FolderModel.id == target_parent,
                FolderModel.user_id == current_user.id,
                FolderModel.deleted_at == None
            ).first()
            if not parent:
                raise HTTPException(status_code=404, detail="Target parent folder not found")

            if _check_circular_reference(folder.id, target_parent, db):
                raise HTTPException(status_code=400, detail="Cannot move a folder into itself or its descendant")

        if target_parent != old_parent:
            folder.parent_id = target_parent
            moved = True

    folder.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(folder)
    metadata_cache.invalidate_user(current_user.id)

    if renamed:
        await log_folder_event(current_user.id, "rename", folder.id, name=folder.name)
        await audit("folder.rename", "folder", folder.id, {"old_name": old_name, "new_name": folder.name}, current_user.id)
    if moved:
        await log_folder_event(current_user.id, "move", folder.id, parent_id=folder.parent_id)
        await audit("folder.move", "folder", folder.id, {"old_parent": old_parent, "new_parent": folder.parent_id}, current_user.id)
    if renamed or moved:
        await schedule_auto_checkpoint(current_user.id, reason="folder_update", delay_seconds=30)

    return _build_folder_response(folder, db)


@router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_folder(
    folder_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Soft deletes a folder and its contents into trash."""
    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at == None
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    folder_name = folder.name
    now = datetime.now(timezone.utc)
    _soft_delete_folder_recursive(folder, now, db)
    db.commit()
    metadata_cache.invalidate_user(current_user.id)

    await log_folder_event(current_user.id, "delete", folder.id)
    await schedule_auto_checkpoint(current_user.id, reason="folder_delete", delay_seconds=30)
    await audit("folder.delete", "folder", folder.id, {"name": folder_name}, current_user.id)
    return None
