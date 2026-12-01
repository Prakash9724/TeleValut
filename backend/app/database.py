import logging
import time
from sqlalchemy import create_engine, event
from sqlalchemy.orm import declarative_base, sessionmaker
from app.config import get_settings
from app.middleware.timing import add_db_time

logger = logging.getLogger("televault.database")
settings = get_settings()

is_sqlite = settings.DATABASE_URL.startswith("sqlite")

connect_args = (
    {"check_same_thread": False, "timeout": 30.0}
    if is_sqlite
    else {}
)

engine_kwargs = {
    "connect_args": connect_args,
    "pool_pre_ping": True,
}

if is_sqlite:
    # Small controlled pool for SQLite with WAL mode
    engine_kwargs["pool_size"] = 10
    engine_kwargs["max_overflow"] = 10
    engine_kwargs["pool_recycle"] = 300
else:
    # PostgreSQL settings
    engine_kwargs["pool_size"] = 10
    engine_kwargs["max_overflow"] = 10
    engine_kwargs["pool_recycle"] = 1800

engine = create_engine(settings.DATABASE_URL, **engine_kwargs)


@event.listens_for(engine, "connect")
def set_sqlite_pragma(dbapi_connection, connection_record):
    if is_sqlite:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=15000")
        cursor.close()


@event.listens_for(engine, "checkout")
def receive_checkout(dbapi_connection, connection_record, connection_proxy):
    pool = engine.pool
    if hasattr(pool, "checkedout") and hasattr(pool, "size"):
        checked_out = pool.checkedout()
        max_overflow = getattr(pool, "_max_overflow", 0)
        total_capacity = pool.size() + max_overflow
        if total_capacity > 0:
            usage = checked_out / total_capacity
            if usage >= 0.7:
                logger.warning(
                    f"[DB Pool Alert] High connection pool usage: {checked_out}/{total_capacity} "
                    f"({usage * 100:.1f}%), overflow: {getattr(pool, 'overflow', lambda: 0)()}"
                )


@event.listens_for(engine, "before_cursor_execute")
def before_cursor_execute(conn, cursor, statement, parameters, context, executemany):
    context._query_start_time = time.perf_counter()


@event.listens_for(engine, "after_cursor_execute")
def after_cursor_execute(conn, cursor, statement, parameters, context, executemany):
    if hasattr(context, "_query_start_time"):
        dur_ms = (time.perf_counter() - context._query_start_time) * 1000.0
        add_db_time(dur_ms)


SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    import app.models  # ensure models are imported
    Base.metadata.create_all(bind=engine)
