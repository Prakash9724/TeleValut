import os
from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.config import get_settings
from app.database import init_db
from app.routers import auth_router, files_router, folders_router, trash_router, uploads_router
from app.services.telegram_client import disconnect_all_clients

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: Ensure DB tables exist and temp directories are ready
    init_db()
    os.makedirs(settings.TEMP_UPLOAD_DIR, exist_ok=True)
    yield
    # Shutdown: Disconnect any active Telegram clients
    await disconnect_all_clients()


app = FastAPI(
    title="TeleVault Backend API",
    description="Personal Cloud Storage powered by Telegram MTProto backend",
    version="0.2.0",
    lifespan=lifespan
)

# CORS configuration for web frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include Routers
app.include_router(auth_router)
app.include_router(files_router)
app.include_router(folders_router)
app.include_router(trash_router)
app.include_router(uploads_router)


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
    return {"status": "ok"}
