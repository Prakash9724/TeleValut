from app.routers.auth import router as auth_router
from app.routers.files import router as files_router
from app.routers.folders import router as folders_router
from app.routers.trash import router as trash_router
from app.routers.uploads import router as uploads_router

__all__ = ["auth_router", "files_router", "folders_router", "trash_router", "uploads_router"]
