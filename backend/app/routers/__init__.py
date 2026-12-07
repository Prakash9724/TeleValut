from app.routers.auth import router as auth_router
from app.routers.documents import router as documents_router
from app.routers.files import router as files_router
from app.routers.folders import router as folders_router
from app.routers.trash import router as trash_router
from app.routers.uploads import router as uploads_router
from app.routers.import_sources import router as import_router
from app.routers.thumbnails import router as thumbnails_router
from app.routers.events import router as events_router
from app.routers.vault import router as vault_router
from app.routers.integrity import router as integrity_router
from app.routers.mirrors import router as mirrors_router
from app.routers.totp import router as totp_router
from app.routers.activity import router as activity_router
from app.routers.locked import router as locked_router
from app.routers.search import router as search_router
from app.routers.favorites import router as favorites_router
from app.routers.stats import router as stats_router
from app.routers.share import router as share_router
from app.routers.sync import router as sync_router
from app.routers.devices import router as devices_router

__all__ = [
    "auth_router",
    "documents_router",
    "files_router",
    "folders_router",
    "trash_router",
    "uploads_router",
    "import_router",
    "thumbnails_router",
    "events_router",
    "vault_router",
    "integrity_router",
    "mirrors_router",
    "totp_router",
    "activity_router",
    "locked_router",
    "search_router",
    "favorites_router",
    "stats_router",
    "share_router",
    "sync_router",
    "devices_router",
]
