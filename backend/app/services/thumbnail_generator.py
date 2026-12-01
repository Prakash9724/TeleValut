import os
import shutil
import base64
import logging
import subprocess
from datetime import datetime
from typing import Any, Dict, Optional, Tuple
from PIL import Image, ImageOps

logger = logging.getLogger("televault.thumbnails")

# Register HEIF/HEIC opener if pillow-heif is installed
try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception as e:
    logger.debug(f"pillow-heif registration skipped: {e}")

# Import blurhash if available
try:
    import blurhash
except ImportError:
    blurhash = None

from app.config import BASE_DIR

DERIVED_ROOT = os.path.join(BASE_DIR, "data", "derived")

SIZES = {
    "tiny": 32,
    "sm": 256,
    "md": 720,
    "preview": 1600,
}


def get_dominant_color(img: Image.Image) -> str:
    """Computes average hex color (#RRGGBB) from an image."""
    try:
        small = img.resize((1, 1), Image.Resampling.BOX).convert("RGB")
        r, g, b = small.getpixel((0, 0))
        return f"#{r:02x}{g:02x}{b:02x}"
    except Exception:
        return "#7F8C8D"


def compute_blurhash(img: Image.Image) -> Optional[str]:
    """Generates a compact BlurHash string from an image."""
    if not blurhash:
        return None
    try:
        # Resize to small dimension for fast encoding
        thumb = img.copy()
        thumb.thumbnail((64, 64), Image.Resampling.LANCZOS)
        rgb_thumb = thumb.convert("RGB")
        return blurhash.encode(rgb_thumb, x_components=4, y_components=3)
    except Exception as e:
        logger.warning(f"Failed to generate blurhash: {e}")
        return None


def extract_exif_taken_at(img: Image.Image) -> Optional[datetime]:
    """Extracts DateTimeOriginal or DateTime from image EXIF data."""
    try:
        exif = img.getexif()
        if not exif:
            return None
        # 36867 = DateTimeOriginal, 306 = DateTime
        date_str = exif.get(36867) or exif.get(306)
        if date_str:
            clean_str = str(date_str).strip()[:19]
            return datetime.strptime(clean_str, "%Y:%m:%d %H:%M:%S")
    except Exception:
        pass
    return None


def extract_video_frame_and_duration(video_path: str, output_frame_path: str) -> Tuple[bool, Optional[float], Optional[str]]:
    """
    Extracts a frame at 1s using ffmpeg and probes video duration with ffprobe.
    Returns (success, duration_seconds, error_msg).
    """
    duration = None
    err_msg = None
    try:
        # Probe duration
        probe_cmd = [
            "ffprobe", "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            video_path
        ]
        res = subprocess.run(probe_cmd, capture_output=True, text=True, timeout=10)
        if res.returncode == 0 and res.stdout.strip():
            duration = float(res.stdout.strip())
    except Exception as pe:
        err_msg = f"ffprobe probe failed: {pe}"

    # Extract frame
    seek_time = "00:00:01"
    if duration and duration < 1.0:
        seek_time = "00:00:00.1"

    cmd = [
        "ffmpeg", "-y",
        "-ss", seek_time,
        "-i", video_path,
        "-vframes", "1",
        "-q:v", "2",
        output_frame_path
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, timeout=15)
        if os.path.exists(output_frame_path) and os.path.getsize(output_frame_path) > 0:
            return True, duration, None
        else:
            err_msg = err_msg or "ffmpeg extraction produced 0-byte frame"
    except FileNotFoundError:
        err_msg = "ffmpeg binary not found on system PATH"
        logger.warning(f"ffmpeg not installed or not in PATH: {err_msg}")
    except Exception as e:
        err_msg = f"ffmpeg frame extraction error: {e}"
        logger.warning(f"ffmpeg frame extraction failed: {e}")

    return False, duration, err_msg


def generate_thumbnails(
    source_path: str,
    file_id: str,
    mime_type: Optional[str] = None
) -> Dict[str, Any]:
    """
    Processes an image or video file, creates tiny/sm/md/preview WebP images,
    and returns metadata to save in the files table.
    """
    is_image = mime_type and mime_type.startswith("image/")
    is_video = mime_type and mime_type.startswith("video/")

    # Also detect from file extension if mime_type is generic
    ext = os.path.splitext(source_path)[1].lower()
    if not is_image and ext in [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp", ".tiff", ".heic", ".heif"]:
        is_image = True
    if not is_video and ext in [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]:
        is_video = True

    if not is_image and not is_video:
        return {
            "has_thumbnail": False,
            "thumbnail_status": "ready",
            "width": None,
            "height": None,
            "aspect_ratio": None,
            "dominant_color": None,
            "blurhash": None,
            "duration_seconds": None,
            "taken_at": None,
        }

    derived_dir = os.path.join(DERIVED_ROOT, file_id)
    os.makedirs(derived_dir, exist_ok=True)

    temp_frame_path = None
    duration_seconds = None
    process_path = source_path

    try:
        if is_video:
            temp_frame_path = os.path.join(derived_dir, "extracted_frame.jpg")
            ok, duration_seconds, err_msg = extract_video_frame_and_duration(source_path, temp_frame_path)
            if ok:
                process_path = temp_frame_path
            else:
                return {
                    "has_thumbnail": False,
                    "thumbnail_status": "failed",
                    "thumbnail_last_error": err_msg or "ffmpeg video extraction failed",
                    "duration_seconds": duration_seconds,
                }

        # Open image with Pillow
        with Image.open(process_path) as raw_img:
            # Handle EXIF orientation
            img = ImageOps.exif_transpose(raw_img)
            taken_at = extract_exif_taken_at(raw_img)

            width, height = img.size
            aspect_ratio = round(width / height, 4) if height > 0 else 1.0
            dominant_color = get_dominant_color(img)
            blurhash_val = compute_blurhash(img)

            # Generate all sizes in WEBP format, quality ~78
            for size_name, max_edge in SIZES.items():
                target_path = os.path.join(derived_dir, f"{size_name}.webp")
                
                # Make copy and resize
                sized = img.copy()
                sized.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
                
                # If RGBA, keep RGBA; if P or others, convert to RGB/RGBA
                if sized.mode in ("RGBA", "LA") or (sized.mode == "P" and "transparency" in sized.info):
                    sized.save(target_path, format="WEBP", quality=78, method=4)
                else:
                    sized.convert("RGB").save(target_path, format="WEBP", quality=78, method=4)

            # Generate inline base64 WebP data URI for instant first paint LQIP
            tiny_data_uri = None
            tiny_path = os.path.join(derived_dir, "tiny.webp")
            if os.path.exists(tiny_path):
                try:
                    with open(tiny_path, "rb") as tf:
                        raw_bytes = tf.read()
                        if raw_bytes:
                            tiny_data_uri = f"data:image/webp;base64,{base64.b64encode(raw_bytes).decode('ascii')}"
                except Exception as b64_err:
                    logger.debug(f"Failed to encode tiny_data_uri: {b64_err}")

            return {
                "has_thumbnail": True,
                "thumbnail_status": "ready",
                "width": width,
                "height": height,
                "aspect_ratio": aspect_ratio,
                "dominant_color": dominant_color,
                "blurhash": blurhash_val,
                "tiny_data_uri": tiny_data_uri,
                "duration_seconds": duration_seconds,
                "taken_at": taken_at,
            }

    except Exception as e:
        logger.error(f"Thumbnail generation error for {file_id}: {e}")
        return {
            "has_thumbnail": False,
            "thumbnail_status": "failed",
        }
    finally:
        if temp_frame_path and os.path.exists(temp_frame_path):
            try:
                os.remove(temp_frame_path)
            except OSError:
                pass


def get_thumbnail_path(file_id: str, size: str) -> Optional[str]:
    """Returns absolute path to derived WebP image if it exists."""
    clean_size = size.lower().strip()
    if clean_size not in SIZES:
        clean_size = "sm"
    path = os.path.join(DERIVED_ROOT, file_id, f"{clean_size}.webp")
    return path if os.path.exists(path) else None

