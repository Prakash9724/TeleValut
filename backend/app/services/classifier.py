"""
Canonical File Category & Subtype Classifier for TeleVault (Task P2).

Single source of truth shared across upload, import, backfill, search, stats,
photos, and category count endpoints.

Categories (exact set):
    photo, video, audio, document, archive, other
"""

import re
from typing import Any, Dict, Iterable, Optional, Tuple

CATEGORIES = ("photo", "video", "audio", "document", "archive", "other")

GENERIC_MIMES = {
    "",
    "application/octet-stream",
    "binary/octet-stream",
    "application/unknown",
    "application/x-unknown",
    "unknown/unknown",
}

RAW_EXTS = {"dng", "cr2", "nef", "arw", "orf", "rw2", "pef", "srw"}
PHOTO_EXTS = {
    "jpg", "jpeg", "png", "webp", "heic", "heif", "avif", "bmp", "tiff", "tif",
    "gif", "svg", "ico", *RAW_EXTS,
}
VIDEO_EXTS = {"mp4", "mov", "mkv", "webm", "avi", "3gp", "m4v", "mpeg", "mpg", "ts"}
AUDIO_EXTS = {"mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "wma"}

WORD_EXTS = {"doc", "docx", "odt", "rtf"}
EXCEL_EXTS = {"xls", "xlsx", "ods", "csv"}
PPT_EXTS = {"ppt", "pptx", "odp"}
TEXT_EXTS = {"txt", "md", "markdown", "html", "htm", "log"}
CODE_EXTS = {
    "json", "xml", "py", "js", "jsx", "tsx", "java", "kt", "kts",
    "c", "h", "cpp", "hpp", "cc", "cs", "go", "rs", "rb", "php", "swift",
    "css", "scss", "sass", "less", "sql", "sh", "bash", "zsh", "ps1",
    "yaml", "yml", "toml", "ini", "cfg", "conf",
}
EBOOK_EXTS = {"epub", "mobi", "azw3"}
DOCUMENT_EXTS = {"pdf", *WORD_EXTS, *EXCEL_EXTS, *PPT_EXTS, *TEXT_EXTS, *CODE_EXTS, *EBOOK_EXTS}
ARCHIVE_EXTS = {"zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "apk"}

WORD_MIMES = {
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.oasis.opendocument.text",
    "application/rtf",
    "text/rtf",
}
EXCEL_MIMES = {
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.oasis.opendocument.spreadsheet",
    "text/csv",
    "application/csv",
}
PPT_MIMES = {
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.oasis.opendocument.presentation",
}
CODE_MIMES = {
    "application/json",
    "text/json",
    "application/xml",
    "text/xml",
    "application/javascript",
    "text/javascript",
    "application/typescript",
    "text/typescript",
    "text/x-python",
    "text/x-java",
    "text/x-java-source",
    "text/x-c",
    "text/x-c++",
    "text/css",
    "application/sql",
    "application/x-yaml",
    "text/yaml",
}
ARCHIVE_MIMES = {
    "application/zip",
    "application/x-zip-compressed",
    "application/rar",
    "application/vnd.rar",
    "application/x-rar-compressed",
    "application/x-7z-compressed",
    "application/x-tar",
    "application/gzip",
    "application/x-gzip",
    "application/x-bzip2",
    "application/x-xz",
    "application/vnd.android.package-archive",
}

SCREEN_REC_PATTERN = re.compile(
    r"(screen[-_\s]?rec(?:ord(?:ing)?)?|screencast|screen[-_\s]?capture|srecorder|rpreplay|bandicam|obs[-_\s]?\d)",
    re.IGNORECASE,
)


def _extract_ext(filename: Optional[str]) -> str:
    if not filename:
        return ""
    base = filename.rsplit("/", 1)[-1].rsplit("\\", 1)[-1].strip()
    if "." not in base:
        return ""
    ext = base.rsplit(".", 1)[-1].lower()
    return ext if len(ext) <= 12 else ""


def _video_subtype(filename: Optional[str], is_video_note: bool = False) -> str:
    if is_video_note:
        return "video_note"
    if filename and SCREEN_REC_PATTERN.search(filename):
        return "screen_recording"
    return "video"


def _photo_subtype(ext: str, mime: str) -> str:
    if ext == "gif" or mime == "image/gif":
        return "gif"
    if ext == "svg" or mime == "image/svg+xml":
        return "vector"
    if ext in RAW_EXTS or mime in {
        "image/x-adobe-dng",
        "image/x-canon-cr2",
        "image/x-nikon-nef",
        "image/x-sony-arw",
        "image/x-dcraw",
    }:
        return "raw"
    return "photo"


def _doc_subtype(ext: str, mime: str) -> str:
    if ext == "pdf" or mime == "application/pdf":
        return "pdf"
    if ext in WORD_EXTS or mime in WORD_MIMES:
        return "word"
    if ext in EXCEL_EXTS or mime in EXCEL_MIMES:
        return "excel"
    if ext in PPT_EXTS or mime in PPT_MIMES:
        return "powerpoint"
    if ext in EBOOK_EXTS or mime == "application/epub+zip":
        return "ebook"
    if ext in CODE_EXTS or mime in CODE_MIMES:
        return "code"
    if ext in TEXT_EXTS or mime.startswith("text/"):
        return "text"
    return "other"


def _inspect_telegram_attributes(telegram_attributes: Any) -> Dict[str, bool]:
    """Extracts video/audio/voice/video_note flags from Telethon objects or plain dicts."""
    flags = {
        "has_video": False,
        "is_video_note": False,
        "has_audio": False,
        "is_voice": False,
        "is_animated": False,
    }
    if not telegram_attributes:
        return flags

    if isinstance(telegram_attributes, dict):
        if telegram_attributes.get("is_video_note") or telegram_attributes.get("round_message"):
            flags["has_video"] = True
            flags["is_video_note"] = True
        if telegram_attributes.get("is_video") or (
            telegram_attributes.get("duration_seconds")
            and telegram_attributes.get("width")
            and telegram_attributes.get("height")
        ):
            flags["has_video"] = True
        if telegram_attributes.get("is_voice") or telegram_attributes.get("voice"):
            flags["has_audio"] = True
            flags["is_voice"] = True
        if telegram_attributes.get("is_audio"):
            flags["has_audio"] = True
        if telegram_attributes.get("is_animated"):
            flags["is_animated"] = True
        return flags

    if isinstance(telegram_attributes, Iterable) and not isinstance(telegram_attributes, (str, bytes)):
        for attr in telegram_attributes:
            cls_name = attr.__class__.__name__
            if isinstance(attr, dict):
                sub = _inspect_telegram_attributes(attr)
                for k, v in sub.items():
                    flags[k] = flags[k] or v
            elif cls_name == "DocumentAttributeVideo":
                flags["has_video"] = True
                if getattr(attr, "round_message", False):
                    flags["is_video_note"] = True
            elif cls_name == "DocumentAttributeAudio":
                flags["has_audio"] = True
                if getattr(attr, "voice", False):
                    flags["is_voice"] = True
            elif cls_name == "DocumentAttributeAnimated":
                flags["is_animated"] = True

    return flags


def _sniff_magic_bytes(magic: Optional[bytes], ext: str) -> Optional[Tuple[str, str]]:
    if not magic or len(magic) < 4:
        return None
    head = magic[:64]

    if head.startswith(b"\xff\xd8\xff"):
        return ("photo", "photo")
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return ("photo", "photo")
    if head.startswith((b"GIF87a", b"GIF89a")):
        return ("photo", "gif")
    if head.startswith(b"BM") and ext == "bmp":
        return ("photo", "photo")
    if head.startswith(b"RIFF") and len(head) >= 12:
        fourcc = head[8:12]
        if fourcc == b"WEBP":
            return ("photo", "photo")
        if fourcc == b"AVI ":
            return ("video", "video")
        if fourcc == b"WAVE":
            return ("audio", "audio")
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return ("video", "video")
    if len(head) >= 12 and head[4:8] == b"ftyp":
        brand = head[8:12].lower()
        if brand in {b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1", b"avif"}:
            return ("photo", "photo")
        if brand in {b"m4a ", b"m4b "}:
            return ("audio", "audio")
        return ("video", "video")
    if head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0 and ext != "ts"):
        return ("audio", "audio")
    if head.startswith((b"fLaC", b"OggS")):
        return ("audio", "audio")
    if head.startswith(b"%PDF-"):
        return ("document", "pdf")
    if head.startswith(b"PK\x03\x04"):
        if ext == "apk":
            return ("archive", "apk")
        return ("archive", "archive")
    if head.startswith((b"Rar!\x1a\x07", b"7z\xbc\xaf\x27\x1c", b"\x1f\x8b\x08")):
        return ("archive", "archive")
    if head.lstrip().lower().startswith(b"<svg"):
        return ("photo", "vector")

    return None


def classify(
    mime: Optional[str] = None,
    filename: Optional[str] = None,
    telegram_attributes: Any = None,
    magic_bytes: Optional[bytes] = None,
) -> Tuple[str, str]:
    """
    Canonical classifier returning (category, subtype).

    Order of precedence:
    1. Telegram attributes (DocumentAttributeVideo / DocumentAttributeAudio, incl. video_note / voice_note)
    2. Specific non-generic MIME type (ignoring application/octet-stream)
    3. Filename extension fallback table
    4. Magic-byte header sniff when available
    5. Fallback -> ("other", "other")
    """
    clean_mime = (mime or "").split(";")[0].strip().lower()
    ext = _extract_ext(filename)

    # 1. Telegram attributes
    tg = _inspect_telegram_attributes(telegram_attributes)
    if tg["has_video"]:
        if ext == "gif" and not tg["is_video_note"]:
            return ("photo", "gif")
        return ("video", _video_subtype(filename, is_video_note=tg["is_video_note"]))
    if tg["has_audio"]:
        return ("audio", "voice_note" if tg["is_voice"] else "audio")
    if tg["is_animated"]:
        if ext == "gif" or clean_mime == "image/gif":
            return ("photo", "gif")
        if clean_mime.startswith("video/") or ext in VIDEO_EXTS:
            return ("video", "video")

    # 2. Specific non-generic MIME type
    is_generic = clean_mime in GENERIC_MIMES
    if not is_generic:
        if clean_mime.startswith("image/"):
            return ("photo", _photo_subtype(ext, clean_mime))
        if clean_mime.startswith("video/"):
            return ("video", _video_subtype(filename))
        if clean_mime.startswith("audio/"):
            is_voice_name = bool(filename and ("voice" in filename.lower() or "ptt" in filename.lower()))
            return ("audio", "voice_note" if is_voice_name else "audio")
        if clean_mime == "application/vnd.android.package-archive":
            return ("archive", "apk")
        if clean_mime in ARCHIVE_MIMES or any(tok in clean_mime for tok in ("zip", "rar", "7z", "tar", "compressed")):
            if clean_mime == "application/epub+zip" or ext == "epub":
                return ("document", "ebook")
            if ext in WORD_EXTS | EXCEL_EXTS | PPT_EXTS:
                return ("document", _doc_subtype(ext, clean_mime))
            return ("archive", "apk" if ext == "apk" else "archive")
        if (
            clean_mime == "application/pdf"
            or clean_mime == "application/epub+zip"
            or clean_mime in WORD_MIMES
            or clean_mime in EXCEL_MIMES
            or clean_mime in PPT_MIMES
            or clean_mime in CODE_MIMES
            or clean_mime.startswith("text/")
            or clean_mime in {"application/xhtml+xml"}
        ):
            # Disambiguate TypeScript vs MPEG-TS when text/typescript or application/typescript
            if ext == "ts" and clean_mime in {"application/typescript", "text/typescript", "text/plain"}:
                return ("document", "code")
            return ("document", _doc_subtype(ext, clean_mime))

    # 3. Extension fallback table (when MIME is missing, generic octet-stream, or unrecognized)
    if ext in RAW_EXTS:
        return ("photo", "raw")
    if ext == "gif":
        return ("photo", "gif")
    if ext == "svg":
        return ("photo", "vector")
    if ext in PHOTO_EXTS:
        return ("photo", "photo")
    if ext in VIDEO_EXTS:
        # Check if TypeScript text content was passed as magic bytes for a .ts file
        if ext == "ts" and magic_bytes and not magic_bytes.startswith(b"\x47"):
            try:
                sample = magic_bytes.decode("utf-8")
                if any(kw in sample for kw in ("import ", "export ", "const ", "interface ", "type ", "function ")):
                    return ("document", "code")
            except UnicodeDecodeError:
                pass
        return ("video", _video_subtype(filename))
    if ext in AUDIO_EXTS:
        return ("audio", "audio")
    if ext in DOCUMENT_EXTS:
        return ("document", _doc_subtype(ext, clean_mime))
    if ext in ARCHIVE_EXTS:
        return ("archive", "apk" if ext == "apk" else "archive")

    # 4. Magic-byte sniff for ambiguous / unknown extensions
    sniffed = _sniff_magic_bytes(magic_bytes, ext)
    if sniffed:
        return sniffed

    # 5. Everything else
    return ("other", "other")
