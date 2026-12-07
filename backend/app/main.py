import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import ORJSONResponse
from starlette.middleware.gzip import GZipMiddleware
from app.config import BASE_DIR, get_settings
from app.database import init_db
from app.middleware.timing import TimingMiddleware
from app.routers import (
    auth_router,
    documents_router,
    events_router,
    files_router,
    folders_router,
    import_router,
    thumbnails_router,
    trash_router,
    uploads_router,
    vault_router,
    integrity_router,
    mirrors_router,
    totp_router,
    activity_router,
    locked_router,
    search_router,
    favorites_router,
    stats_router,
    share_router,
    sync_router,
    devices_router,
)
from app.services.sync_service import sync_history_pruner_loop
from app.routers.files import list_photos
from app.schemas.file import FileListResponse
from app.services.telegram_client import disconnect_all_clients
from app.services.thumbnail_generator import check_capabilities
from app.services.thumbnail_worker import start_thumbnail_workers, stop_thumbnail_workers
from app.services.secrets_filter import setup_secrets_log_filter
from app.services.job_runner import job_runner
from app.services.integrity_service import integrity_service
import app.services.mirror_service

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: Ensure DB tables exist and temp directories are ready
    setup_secrets_log_filter()
    init_db()
    os.makedirs(settings.TEMP_UPLOAD_DIR, exist_ok=True)
    os.makedirs(os.path.join(BASE_DIR, "data", "derived"), exist_ok=True)
    caps = check_capabilities()
    if not caps.get("ffmpeg"):
        import logging
        logging.getLogger("televault.startup").warning(
            "ffmpeg binary NOT found! Video thumbnails will fail until ffmpeg is installed or FFMPEG_PATH is configured."
        )
    if not caps.get("heif"):
        import logging
        logging.getLogger("televault.startup").warning("pillow-heif not available; HEIC/HEIF thumbnails may fail.")
    if not caps.get("pdf"):
        import logging
        logging.getLogger("televault.startup").warning("PyMuPDF/pdf2image not available; PDF thumbnails disabled.")
    start_thumbnail_workers()
    await job_runner.start()
    import asyncio
    pruner_task = asyncio.create_task(sync_history_pruner_loop())
    yield
    # Shutdown: Disconnect background workers and active Telegram clients
    pruner_task.cancel()
    await asyncio.gather(pruner_task, return_exceptions=True)
    await job_runner.stop()
    await stop_thumbnail_workers()
    await disconnect_all_clients()


app = FastAPI(
    title="TeleVault Backend API",
    description="Personal Cloud Storage powered by Telegram MTProto backend",
    version="0.2.0",
    default_response_class=ORJSONResponse,
    lifespan=lifespan
)

# Server-Timing and performance telemetry middleware
app.add_middleware(TimingMiddleware)

# GZip compression for responses >= 500 bytes
app.add_middleware(GZipMiddleware, minimum_size=500)

# CORS configuration for web frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Server-Timing", "Content-Range", "Accept-Ranges", "ETag"],
)

# Include Routers
app.include_router(auth_router)
app.include_router(auth_router, prefix="/api")
app.include_router(documents_router)
app.include_router(documents_router, prefix="/api")
app.include_router(files_router)
app.include_router(files_router, prefix="/api")
app.include_router(folders_router)
app.include_router(folders_router, prefix="/api")
app.include_router(trash_router)
app.include_router(trash_router, prefix="/api")
app.include_router(uploads_router)
app.include_router(uploads_router, prefix="/api")
app.include_router(events_router)
app.include_router(events_router, prefix="/api")
app.include_router(import_router)
app.include_router(import_router, prefix="/api")
app.include_router(thumbnails_router)
app.include_router(thumbnails_router, prefix="/api")
app.include_router(vault_router)
app.include_router(vault_router, prefix="/api")
app.include_router(integrity_router)
app.include_router(integrity_router, prefix="/api")
app.include_router(mirrors_router)
app.include_router(mirrors_router, prefix="/api")
app.include_router(totp_router)
app.include_router(totp_router, prefix="/api")
app.include_router(activity_router)
app.include_router(activity_router, prefix="/api")
app.include_router(locked_router)
app.include_router(locked_router, prefix="/api")
app.include_router(search_router)
app.include_router(search_router, prefix="/api")
app.include_router(favorites_router)
app.include_router(favorites_router, prefix="/api")
app.include_router(stats_router)
app.include_router(stats_router, prefix="/api")
app.include_router(share_router)
app.include_router(share_router, prefix="/api")
app.include_router(sync_router)
app.include_router(sync_router, prefix="/api")
app.include_router(devices_router)
app.include_router(devices_router, prefix="/api")
app.add_api_route("/photos", list_photos, methods=["GET"], response_model=FileListResponse)
app.add_api_route("/api/photos", list_photos, methods=["GET"], response_model=FileListResponse)


@app.get("/")
def root():
    return {
        "app": "TeleVault API",
        "version": "0.2.0",
        "status": "online",
        "docs_url": "/docs"
    }


@app.get("/health")
def health():
    return {"status": "ok", "capabilities": check_capabilities()}
