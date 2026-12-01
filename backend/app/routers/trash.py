import logging
from datetime import datetime, timezone
from typing import List, Optional
from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from sqlalchemy.orm import Session
from app.database import get_db
from app.dependencies import get_current_user
from app.models.file import File as FileModel
from app.models.folder import Folder as FolderModel
from app.models.user import User
from app.services.telegram_client import get_user_client, get_channel_entity
from app.schemas.trash import (
    EmptyTrashResponse,
    RestoreResponse,
    TrashItem,
    TrashListResponse,
)
from app.services.caption_sync import schedule_caption_sync
from app.services.audit import audit
from app.services.folder_log import log_file_hard_delete, log_folder_event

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

    await schedule_caption_sync(file_record.id, current_user.id)
    await audit("file.restore", "file", file_record.id, {"name": file_record.name}, current_user.id)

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
    delete_from_telegram: bool = Query(False),
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Permanently purges a file from the database. Optionally deletes message from Telegram."""
    if current_user.totp_enabled:
        from app.services.totp_service import verify_step_up_token
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required for this action. Please confirm with your authenticator.",
                headers={"X-Step-Up-Required": "true"},
            )

    file_record = db.query(FileModel).filter(
        FileModel.id == file_id,
        FileModel.user_id == current_user.id
    ).first()

    if not file_record:
        raise HTTPException(status_code=404, detail="File not found")

    file_name = file_record.name
    if delete_from_telegram and file_record.tg_message_id:
        try:
            client = await get_user_client(current_user)
            channel_peer = await get_channel_entity(client, current_user, file_record.tg_channel_id)
            await client.delete_messages(channel_peer, [file_record.tg_message_id])
        except Exception as e:
            logging.getLogger(__name__).warning(f"Failed to delete telegram message for purged file {file_id}: {e}")

    db.delete(file_record)
    db.commit()

    # Log TV1X event so rebuilder knows this file is permanently purged
    await log_file_hard_delete(current_user.id, file_id)
    await audit("file.hard_delete", "file", file_id, {"name": file_name}, current_user.id)

    return None


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def permanently_delete_folder(
    folder_id: str,
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Permanently purges a folder and all its contents from the database."""
    if current_user.totp_enabled:
        from app.services.totp_service import verify_step_up_token
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required for this action. Please confirm with your authenticator.",
                headers={"X-Step-Up-Required": "true"},
            )

    folder = db.query(FolderModel).filter(
        FolderModel.id == folder_id,
        FolderModel.user_id == current_user.id
    ).first()

    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    folder_name = folder.name
    
    # Collect all nested file and folder IDs for event logging
    def _collect_ids(fld: FolderModel):
        f_ids = [f.id for f in db.query(FileModel.id).filter(FileModel.folder_id == fld.id).all()]
        sub_fld_ids = []
        for sf in db.query(FolderModel).filter(FolderModel.parent_id == fld.id).all():
            sub_ids, sub_files = _collect_ids(sf)
            sub_fld_ids.append(sf.id)
            sub_fld_ids.extend(sub_ids)
            f_ids.extend(sub_files)
        return sub_fld_ids, f_ids

    child_folder_ids, nested_file_ids = _collect_ids(folder)

    _hard_delete_folder_recursive(folder, db)
    db.commit()

    # Log TV1X for all nested files and TV1F for all purged folders
    for fid in nested_file_ids:
        await log_file_hard_delete(current_user.id, fid)
    for fid in child_folder_ids:
        await log_folder_event(current_user.id, "delete", fid)
    await log_folder_event(current_user.id, "delete", folder_id)
    await audit("folder.hard_delete", "folder", folder_id, {"name": folder_name}, current_user.id)

    return None


@router.delete("/empty", response_model=EmptyTrashResponse)
async def empty_trash(
    x_step_up_token: Optional[str] = Header(None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    """Permanently deletes all items currently in trash. Requires step-up verification if 2FA is active."""
    if current_user.totp_enabled:
        from app.services.totp_service import verify_step_up_token
        if not verify_step_up_token(current_user.id, x_step_up_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Step-up authentication required for this action. Please confirm with your authenticator.",
                headers={"X-Step-Up-Required": "true"},
            )

    # Find all trashed files & folders to emit TV1X / TV1F events
    trashed_files = db.query(FileModel.id).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at != None
    ).all()
    trashed_folders = db.query(FolderModel.id).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at != None
    ).all()

    file_ids_to_purge = [r[0] for r in trashed_files]
    folder_ids_to_purge = [r[0] for r in trashed_folders]

    files_count = db.query(FileModel).filter(
        FileModel.user_id == current_user.id,
        FileModel.deleted_at != None
    ).delete(synchronize_session=False)

    folders_count = db.query(FolderModel).filter(
        FolderModel.user_id == current_user.id,
        FolderModel.deleted_at != None
    ).delete(synchronize_session=False)

    db.commit()

    # Log TV1X / TV1F events
    for fid in file_ids_to_purge:
        await log_file_hard_delete(current_user.id, fid)
    for fid in folder_ids_to_purge:
        await log_folder_event(current_user.id, "delete", fid)

    await audit("trash.empty", "trash", "all", {"purged_files": files_count, "purged_folders": folders_count}, current_user.id)

    return EmptyTrashResponse(
        purged_files=files_count,
        purged_folders=folders_count,
        message=f"Purged {files_count} files and {folders_count} folders from trash."
    )

