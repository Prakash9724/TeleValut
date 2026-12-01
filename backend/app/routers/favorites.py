from typing import Optional
from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder
from app.models.user import User
from app.schemas.file import FileListItem
from app.schemas.folder import FolderResponse

router = APIRouter(tags=["favorites"])


class FavoriteToggleRequest(BaseModel):
    is_favorite: Optional[bool] = None


def _toggle_favorite_record(record, req: Optional[FavoriteToggleRequest], db: Session):
    if req is not None and req.is_favorite is not None:
        record.is_favorite = bool(req.is_favorite)
    else:
        record.is_favorite = not bool(getattr(record, "is_favorite", False))
    db.commit()
    db.refresh(record)
    return {
        "id": record.id,
        "is_favorite": bool(record.is_favorite),
        "updated_at": record.updated_at.isoformat() if record.updated_at else None,
    }


@router.post("/files/{file_id}/favorite")
def toggle_file_favorite(
    file_id: str,
    req: Optional[FavoriteToggleRequest] = Body(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Marks or unmarks a file as favorite."""
    file_record = (
        db.query(FileModel)
        .filter(
            FileModel.id == file_id,
            FileModel.user_id == current_user.id,
            FileModel.deleted_at == None,
            FileModel.is_locked == False,
        )
        .first()
    )
    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")
    return _toggle_favorite_record(file_record, req, db)


@router.post("/folders/{folder_id}/favorite")
def toggle_folder_favorite(
    folder_id: str,
    req: Optional[FavoriteToggleRequest] = Body(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Marks or unmarks a folder as favorite."""
    folder_record = (
        db.query(Folder)
        .filter(
            Folder.id == folder_id,
            Folder.user_id == current_user.id,
            Folder.deleted_at == None,
            Folder.is_locked == False,
        )
        .first()
    )
    if not folder_record:
        raise HTTPException(status_code=404, detail="Folder not found")
    return _toggle_favorite_record(folder_record, req, db)


@router.get("/favorites")
def list_favorites(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Lists all starred/favorited non-locked, non-trashed files and folders."""
    fav_files = (
        db.query(FileModel)
        .filter(
            FileModel.user_id == current_user.id,
            FileModel.deleted_at == None,
            FileModel.is_locked == False,
            FileModel.is_favorite == True,
        )
        .order_by(FileModel.updated_at.desc())
        .all()
    )

    fav_folders = (
        db.query(Folder)
        .filter(
            Folder.user_id == current_user.id,
            Folder.deleted_at == None,
            Folder.is_locked == False,
            Folder.is_favorite == True,
        )
        .order_by(Folder.updated_at.desc())
        .all()
    )

    folder_ids = [f.id for f in fav_folders]
    sub_counts = {}
    file_counts = {}
    if folder_ids:
        sub_rows = (
            db.query(Folder.parent_id, func.count(Folder.id))
            .filter(
                Folder.user_id == current_user.id,
                Folder.parent_id.in_(folder_ids),
                Folder.deleted_at == None,
                Folder.is_locked == False,
            )
            .group_by(Folder.parent_id)
            .all()
        )
        sub_counts = dict(sub_rows)

        file_rows = (
            db.query(FileModel.folder_id, func.count(FileModel.id))
            .filter(
                FileModel.user_id == current_user.id,
                FileModel.folder_id.in_(folder_ids),
                FileModel.deleted_at == None,
                FileModel.is_locked == False,
            )
            .group_by(FileModel.folder_id)
            .all()
        )
        file_counts = dict(file_rows)

    folder_items = [
        FolderResponse(
            id=f.id,
            name=f.name,
            parent_id=f.parent_id,
            created_at=f.created_at,
            updated_at=f.updated_at,
            is_favorite=bool(f.is_favorite),
            subfolders_count=sub_counts.get(f.id, 0),
            files_count=file_counts.get(f.id, 0),
        ).model_dump(mode="json")
        for f in fav_folders
    ]

    file_items = [
        {
            **FileListItem.model_validate(f).model_dump(mode="json"),
            "thumbnail_ready": f.thumbnail_status == "ready",
        }
        for f in fav_files
    ]

    return {
        "files": file_items,
        "folders": folder_items,
        "total": len(file_items) + len(folder_items),
    }
