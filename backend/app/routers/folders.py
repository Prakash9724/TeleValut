from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.schemas.file import FileResponse
from app.schemas.folder import (
    BreadcrumbItem,
    FolderCreate,
    FolderDetailResponse,
    FolderResponse,
    FolderUpdate,
)

router = APIRouter(prefix="/folders", tags=["folders"])


def _build_folder_response(folder: FolderModel, db: Session) -> FolderResponse:
    subfolders_count = db.query(FolderModel).filter(
        FolderModel.parent_id == folder.id,
        FolderModel.deleted_at == None
    ).count()

    files_count = db.query(FileModel).filter(
        FileModel.folder_id == folder.id,
        FileModel.deleted_at == None
    ).count()

    return FolderResponse(
        id=folder.id,
        name=folder.name,
        parent_id=folder.parent_id,
        created_at=folder.created_at,
        updated_at=folder.updated_at,
        subfolders_count=subfolders_count,
        files_count=files_count
    )


def _get_breadcrumbs(folder: Optional[FolderModel], db: Session) -> List[BreadcrumbItem]:
    crumbs = [BreadcrumbItem(id=None, name="Home")]
    if not folder:
        return crumbs

    curr = folder
    chain = []
    while curr:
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

    return _build_folder_response(folder, db)


@router.get("", response_model=List[FolderResponse])
async def list_folders(
    parent_id: Optional[str] = Query(None, description="Pass folder ID or leave empty for root folders"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Lists folders for the current user, optionally filtered by parent_id."""
    query = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at == None
    )

    if parent_id is not None:
        query = query.filter(FolderModel.parent_id == parent_id)
    else:
        query = query.filter(FolderModel.parent_id == None)

    folders = query.order_by(FolderModel.name.asc()).all()
    return [_build_folder_response(f, db) for f in folders]


@router.get("/{folder_id}", response_model=FolderDetailResponse)
async def get_folder_contents(
    folder_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Returns folder details, breadcrumbs, subfolders, and files inside."""
    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at == None
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    breadcrumbs = _get_breadcrumbs(folder, db)

    subfolders = db.query(FolderModel).filter(
        FolderModel.parent_id == folder.id,
        FolderModel.deleted_at == None
    ).order_by(FolderModel.name.asc()).all()

    files = db.query(FileModel).filter(
        FileModel.folder_id == folder.id,
        FileModel.deleted_at == None
    ).order_by(FileModel.created_at.desc()).all()

    return FolderDetailResponse(
        folder=_build_folder_response(folder, db),
        breadcrumbs=breadcrumbs,
        subfolders=[_build_folder_response(sf, db) for sf in subfolders],
        files=[FileResponse.model_validate(f) for f in files]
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

    if req.name is not None:
        name = req.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="Folder name cannot be empty")
        folder.name = name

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

        folder.parent_id = target_parent

    folder.updated_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(folder)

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

    now = datetime.now(timezone.utc)
    _soft_delete_folder_recursive(folder, now, db)
    db.commit()
    return None

