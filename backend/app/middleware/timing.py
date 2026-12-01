import time
import logging
from contextvars import ContextVar
from starlette.datastructures import MutableHeaders

logger = logging.getLogger("televault.timing")

# Context variables to track sub-timings per request
db_time_var: ContextVar[float] = ContextVar("db_time", default=0.0)
tg_time_var: ContextVar[float] = ContextVar("tg_time", default=0.0)
encode_time_var: ContextVar[float] = ContextVar("encode_time", default=0.0)


def add_db_time(duration_ms: float):
    try:
        db_time_var.set(db_time_var.get() + duration_ms)
    except Exception:
        pass


def add_tg_time(duration_ms: float):
    try:
        tg_time_var.set(tg_time_var.get() + duration_ms)
    except Exception:
        pass


def add_encode_time(duration_ms: float):
    try:
        encode_time_var.set(encode_time_var.get() + duration_ms)
    except Exception:
        pass


class TimingMiddleware:
    """Pure ASGI timing middleware (avoids BaseHTTPMiddleware EndOfStream bugs on concurrent requests)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        db_token = db_time_var.set(0.0)
        tg_token = tg_time_var.set(0.0)
        enc_token = encode_time_var.set(0.0)
        start_time = time.perf_counter()
        bytes_sent = "streamed"

        async def send_wrapper(message):
            nonlocal bytes_sent
            if message["type"] == "http.response.start":
                total_dur_ms = (time.perf_counter() - start_time) * 1000.0
                db_dur = db_time_var.get()
                tg_dur = tg_time_var.get()
                enc_dur = encode_time_var.get()

                headers = MutableHeaders(scope=message)
                headers["Server-Timing"] = (
                    f"total;dur={total_dur_ms:.1f}, "
                    f"db;dur={db_dur:.1f}, "
                    f"tg;dur={tg_dur:.1f}, "
                    f"encode;dur={enc_dur:.1f}"
                )
                bytes_sent = headers.get("content-length", "streamed")
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            total_dur_ms = (time.perf_counter() - start_time) * 1000.0
            db_dur = db_time_var.get()
            tg_dur = tg_time_var.get()
            enc_dur = encode_time_var.get()
            method = scope.get("method", "")
            path = scope.get("path", "")
            logger.info(
                f"[{method}] {path} - total: {total_dur_ms:.1f}ms, "
                f"db: {db_dur:.1f}ms, tg: {tg_dur:.1f}ms, encode: {enc_dur:.1f}ms, "
                f"bytes: {bytes_sent}"
            )
            db_time_var.reset(db_token)
            tg_time_var.reset(tg_token)
            encode_time_var.reset(enc_token)
