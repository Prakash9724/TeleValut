import os
from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB_FILE = os.path.join(BASE_DIR, "televault.db").replace("\\", "/")
DEFAULT_DB_URL = f"sqlite:///{DEFAULT_DB_FILE}"
DEFAULT_TEMP_DIR = os.path.join(BASE_DIR, "temp_uploads")


class Settings(BaseSettings):
    TELEGRAM_API_ID: int = 0
    TELEGRAM_API_HASH: str = ""
    SECRET_KEY: str = "televault_dev_secret_key_change_in_production_8923748239749823"
    DATABASE_URL: str = DEFAULT_DB_URL
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24 * 7  # 7 days
    STORAGE_CHANNEL_NAME: str = "TeleVault Storage"
    TEMP_UPLOAD_DIR: str = DEFAULT_TEMP_DIR
    THUMBNAIL_WORKERS: int = 4
    FFMPEG_PATH: str = ""
    ENABLE_SELF_HEALING_INDEX: bool = True
    ENABLE_AUDIT_LOG: bool = True
    ENABLE_CAPTION_SYNC: bool = True
    ENABLE_OFFICE_PREVIEW: bool = False
    SYNC_RUN_RETENTION_DAYS: int = 90
    SYNC_ITEM_RETENTION_DAYS: int = 30

    model_config = SettingsConfigDict(
        env_file=os.path.join(BASE_DIR, ".env"),
        env_file_encoding="utf-8",
        extra="ignore"
    )


@lru_cache()
def get_settings() -> Settings:
    settings = Settings()
    # Normalize sqlite relative path to absolute backend dir if needed
    if settings.DATABASE_URL.startswith("sqlite:///./"):
        rel_path = settings.DATABASE_URL.replace("sqlite:///./", "")
        abs_path = os.path.join(BASE_DIR, rel_path).replace("\\", "/")
        settings.DATABASE_URL = f"sqlite:///{abs_path}"
    return settings
