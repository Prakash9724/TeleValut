from datetime import datetime, timezone
from typing import List
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.schemas.trash import (
    EmptyTrashResponse,
    RestoreResponse,
    TrashItem,
    TrashListResponse,
)

router = APIRouter(prefix="/trash", tags=["trash"])


def _calculate_days_remaining(deleted_at: datetime) -> int:
    now = datetime.now(timezone.utc)
    # Ensure deleted_at has timezone info if sqlite returned naive
    if deleted_at.tzinfo is None:
        deleted_at = deleted_at.replace(tzinfo=timezone.utc)
    elapsed = (now - deleted_at).days
    return max(0, 30 - elapsed)


def _restore_folder_recursive(folder: FolderModel, db: Session):
    folder.deleted_at = None
    # Restore direct files
    db.query(FileModel).filter(
        FileModel.folder_id == folder.id,
        FileModel.deleted_at != None
    ).update({FileModel.deleted_at: None}, synchronize_session=False)

    # Restore subfolders
    subfolders = db.query(FolderModel).filter(
        FolderModel.parent_id == folder.id,
        FolderModel.deleted_at != None
    ).all()
    for sf in subfolders:
        _restore_folder_recursive(sf, db)


def _hard_delete_folder_recursive(folder: FolderModel, db: Session):
    # Hard delete subfolders
    subfolders = db.query(FolderModel).filter(FolderModel.parent_id == folder.id).all()
    for sf in subfolders:
        _hard_delete_folder_recursive(sf, db)

    # Hard delete files in folder
    db.query(FileModel).filter(FileModel.folder_id == folder.id).delete(synchronize_session=False)
    db.delete(folder)


@router.get("", response_model=TrashListResponse)
async def list_trash(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Lists all soft-deleted files and folders with 30-day retention countdown."""
    deleted_files = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at != None
    ).all()

    # Only show top-level deleted folders to avoid listing every child twice in trash view
    deleted_folders = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at != None
    ).all()

    items: List[TrashItem] = []

    for f in deleted_files:
        items.append(TrashItem(
            id=f.id,
            type="file",
            name=f.name,
            size=f.size,
            mime_type=f.mime_type,
            deleted_at=f.deleted_at,
            days_remaining=_calculate_days_remaining(f.deleted_at)
        ))

    for fo in deleted_folders:
        items.append(TrashItem(
            id=fo.id,
            type="folder",
            name=fo.name,
            size=None,
            mime_type=None,
            deleted_at=fo.deleted_at,
            days_remaining=_calculate_days_remaining(fo.deleted_at)
        ))

    # Sort most recently deleted first
    items.sort(key=lambda x: x.deleted_at, reverse=True)

    return TrashListResponse(
        items=items,
        total=len(items)
    )


@router.post("/files/{file_id}/restore", response_model=RestoreResponse)
async def restore_file(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Restores a soft-deleted file back to its folder or root."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id,
        FileModel.deleted_at != None
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="Deleted file not found in trash")

    # If the parent folder is still deleted, move file to root
    if file_record.folder_id:
        parent = db.query(FolderModel).filter(
            FolderModel.id == file_record.folder_id,
            FolderModel.deleted_at == None
        ).first()
        if not parent:
            file_record.folder_id = None

    file_record.deleted_at = None
    file_record.updated_at = datetime.now(timezone.utc)
    db.commit()

    return RestoreResponse(
        id=file_record.id,
        type="file",
        name=file_record.name,
        message=f"File '{file_record.name}' restored successfully."
    )


@router.post("/folders/{folder_id}/restore", response_model=RestoreResponse)
async def restore_folder(
    folder_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Restores a soft-deleted folder and all nested files and subfolders."""
    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at != None
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Deleted folder not found in trash")

    # If parent folder is still deleted, move this folder to root
    if folder.parent_id:
        parent = db.query(FolderModel).filter(
            FolderModel.id == folder.parent_id,
            FolderModel.deleted_at == None
        ).first()
        if not parent:
            folder.parent_id = None

    _restore_folder_recursive(folder, db)
    db.commit()

    return RestoreResponse(
        id=folder.id,
        type="folder",
        name=folder.name,
        message=f"Folder '{folder.name}' and its contents restored successfully."
    )


@router.delete("/files/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def permanently_delete_file(
    file_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Permanently purges a file from the database."""
    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    db.delete(file_record)
    db.commit()
    return None


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def permanently_delete_folder(
    folder_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Permanently purges a folder and all its contents from the database."""
    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    _hard_delete_folder_recursive(folder, db)
    db.commit()
    return None


@router.delete("/empty", response_model=EmptyTrashResponse)
async def empty_trash(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Permanently deletes all items currently in trash."""
    files_count = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at != None
    ).delete(synchronize_session=False)

    folders_count = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at != None
    ).delete(synchronize_session=False)

    db.commit()

    return EmptyTrashResponse(
        purged_files=files_count,
        purged_folders=folders_count,
        message=f"Purged {files_count} files and {folders_count} folders from trash."
    )

