import json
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
    HEIF_AVAILABLE = True
except Exception as e:
    HEIF_AVAILABLE = False
    logger.debug(f"pillow-heif registration skipped: {e}")

# Import blurhash if available
try:
    import blurhash
except ImportError:
    blurhash = None

from app.config import BASE_DIR, get_settings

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


def resolve_ffmpeg_binaries() -> Tuple[Optional[str], Optional[str]]:
    """Resolves ffmpeg and ffprobe executables using FFMPEG_PATH setting or system PATH."""
    configured = (get_settings().FFMPEG_PATH or "").strip()
    ffmpeg_bin: Optional[str] = None
    ffprobe_bin: Optional[str] = None

    if configured:
        if os.path.isdir(configured):
            for name in ("ffmpeg.exe", "ffmpeg"):
                cand = os.path.join(configured, name)
                if os.path.isfile(cand):
                    ffmpeg_bin = cand
                    break
        elif os.path.isfile(configured):
            ffmpeg_bin = configured
        else:
            ffmpeg_bin = shutil.which(configured)

    if not ffmpeg_bin:
        ffmpeg_bin = shutil.which("ffmpeg")

    if ffmpeg_bin:
        parent = os.path.dirname(ffmpeg_bin)
        for name in ("ffprobe.exe", "ffprobe"):
            cand = os.path.join(parent, name)
            if os.path.isfile(cand):
                ffprobe_bin = cand
                break
    if not ffprobe_bin:
        ffprobe_bin = shutil.which("ffprobe")

    return ffmpeg_bin, ffprobe_bin


def check_capabilities() -> Dict[str, Any]:
    """Probes availability of media processing libraries and external binaries."""
    ffmpeg_bin, ffprobe_bin = resolve_ffmpeg_binaries()
    ffmpeg_ok = False
    ffmpeg_version = None
    if ffmpeg_bin:
        try:
            r = subprocess.run([ffmpeg_bin, "-version"], capture_output=True, text=True, timeout=5)
            if r.returncode == 0:
                ffmpeg_ok = True
                lines = (r.stdout or r.stderr or "").splitlines()
                ffmpeg_version = lines[0] if lines else None
        except Exception:
            ffmpeg_ok = False

    pdf_ok = False
    try:
        import pymupdf  # noqa: F401
        pdf_ok = True
    except ImportError:
        try:
            import fitz  # noqa: F401
            pdf_ok = True
        except ImportError:
            pdf_ok = False

    return {
        "ffmpeg": ffmpeg_ok,
        "ffprobe": bool(ffprobe_bin),
        "ffmpeg_path": ffmpeg_bin,
        "ffmpeg_version": ffmpeg_version,
        "pillow": True,
        "heif": HEIF_AVAILABLE,
        "pdf": pdf_ok,
    }


def extract_video_frame_and_duration(
    video_path: str,
    output_frame_path: str,
) -> Tuple[bool, Optional[float], Optional[int], Optional[int], int, Optional[str]]:
    """
    Probes stream metadata with ffprobe and extracts an oriented JPEG frame with ffmpeg.
    Returns (success, duration_seconds, width, height, rotation_deg, error_msg).
    """
    ffmpeg_bin, ffprobe_bin = resolve_ffmpeg_binaries()
    if not ffmpeg_bin:
        msg = "ffmpeg binary not found (install ffmpeg or set FFMPEG_PATH)"
        logger.error(msg)
        return False, None, None, None, 0, msg

    duration: Optional[float] = None
    width: Optional[int] = None
    height: Optional[int] = None
    rotation = 0
    has_video_stream = True
    probe_err: Optional[str] = None

    if ffprobe_bin:
        try:
            probe_cmd = [
                ffprobe_bin, "-v", "error",
                "-show_entries", "format=duration:stream=codec_type,width,height:stream_tags=rotate:stream_side_data=rotation",
                "-of", "json",
                video_path,
            ]
            res = subprocess.run(probe_cmd, capture_output=True, text=True, timeout=12)
            if res.returncode == 0 and res.stdout.strip():
                pdata = json.loads(res.stdout)
                fmt_dur = (pdata.get("format") or {}).get("duration")
                if fmt_dur not in (None, "N/A"):
                    try:
                        duration = float(fmt_dur)
                    except (TypeError, ValueError):
                        pass
                streams = pdata.get("streams") or []
                vstreams = [s for s in streams if s.get("codec_type") == "video"]
                if not vstreams and streams:
                    has_video_stream = False
                elif vstreams:
                    vs = vstreams[0]
                    width = vs.get("width")
                    height = vs.get("height")
                    raw_rot = (vs.get("tags") or {}).get("rotate")
                    if raw_rot is None:
                        for sd in (vs.get("side_data_list") or []):
                            if "rotation" in sd:
                                raw_rot = sd.get("rotation")
                                break
                    if raw_rot is not None:
                        try:
                            rotation = int(round(float(raw_rot)))
                        except (TypeError, ValueError):
                            rotation = 0
            else:
                probe_err = (res.stderr or "").strip() or f"ffprobe exited {res.returncode}"
        except Exception as pe:
            probe_err = f"ffprobe failed: {pe}"

    if not has_video_stream:
        return False, duration, None, None, 0, "Audio-only file (no video track)"

    seek_sec = 1.0
    if duration is not None and duration > 0:
        seek_sec = round(min(1.0, max(0.05, duration * 0.10)), 2)

    cmd = [
        ffmpeg_bin, "-y",
        "-ss", str(seek_sec),
        "-i", video_path,
        "-vframes", "1",
        "-q:v", "2",
        output_frame_path,
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
        if os.path.exists(output_frame_path) and os.path.getsize(output_frame_path) > 0:
            return True, duration, width, height, rotation, None

        # Retry at t=0 in case keyframe is missing after seek_sec
        cmd_zero = [ffmpeg_bin, "-y", "-i", video_path, "-vframes", "1", "-q:v", "2", output_frame_path]
        res2 = subprocess.run(cmd_zero, capture_output=True, text=True, timeout=20)
        if os.path.exists(output_frame_path) and os.path.getsize(output_frame_path) > 0:
            return True, duration, width, height, rotation, None

        stderr_tail = ((res2.stderr or res.stderr or probe_err or "")[-400:]).strip()
        err_msg = stderr_tail or "ffmpeg produced empty frame"
        return False, duration, width, height, rotation, err_msg
    except FileNotFoundError:
        err_msg = "ffmpeg binary not found on system PATH (set FFMPEG_PATH)"
        logger.error(err_msg)
        return False, duration, width, height, rotation, err_msg
    except Exception as e:
        err_msg = f"ffmpeg frame extraction error: {e}"
        logger.warning(err_msg)
        return False, duration, width, height, rotation, err_msg


def extract_pdf_first_page_image(
    pdf_path: str,
    output_png_path: str,
    target_max_edge: int = 1600,
) -> Tuple[bool, Optional[str]]:
    """
    Renders page 1 of a PDF to PNG using PyMuPDF (fitz) or pdf2image fallback.
    Returns (success, error_msg).
    """
    try:
        try:
            import pymupdf as fitz
        except ImportError:
            import fitz

        with fitz.open(pdf_path) as doc:
            if len(doc) == 0:
                return False, "PDF has 0 pages"
            page = doc[0]
            rect = page.rect
            longest = max(rect.width, rect.height, 1.0)
            zoom = min(3.0, max(1.0, target_max_edge / longest))
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            pix.save(output_png_path)
            if os.path.exists(output_png_path) and os.path.getsize(output_png_path) > 0:
                return True, None
            return False, "PyMuPDF produced empty image"
    except ImportError:
        pass
    except Exception as e:
        logger.warning(f"PyMuPDF PDF render failed for {pdf_path}: {e}")
        return False, f"PyMuPDF error: {e}"

    try:
        from pdf2image import convert_from_path

        pages = convert_from_path(pdf_path, first_page=1, last_page=1, dpi=150)
        if not pages:
            return False, "pdf2image returned 0 pages"
        pages[0].save(output_png_path, format="PNG")
        return os.path.exists(output_png_path), None
    except ImportError:
        return False, "No PDF renderer installed (install pymupdf or pdf2image)"
    except Exception as e:
        logger.warning(f"pdf2image PDF render failed for {pdf_path}: {e}")
        return False, f"pdf2image error: {e}"


def generate_thumbnails(
    source_path: str,
    file_id: str,
    mime_type: Optional[str] = None
) -> Dict[str, Any]:
    """
    Processes an image, video, or PDF file, creates tiny/sm/md/preview WebP images,
    and returns metadata to save in the files table.
    """
    clean_mime = (mime_type or "").lower()
    is_image = clean_mime.startswith("image/")
    is_video = clean_mime.startswith("video/")
    is_pdf = clean_mime == "application/pdf"

    # Also detect from file extension if mime_type is generic
    ext = os.path.splitext(source_path)[1].lower()
    if not is_image and ext in [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp", ".tiff", ".heic", ".heif"]:
        is_image = True
    if not is_video and ext in [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v", ".3gp", ".mpeg", ".mpg", ".ts"]:
        is_video = True
    if not is_pdf and ext == ".pdf":
        is_pdf = True

    if not is_image and not is_video and not is_pdf:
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
    extracted_video_meta = None
    process_path = source_path

    try:
        if is_video:
            temp_frame_path = os.path.join(derived_dir, "extracted_frame.jpg")
            ok, duration_seconds, _vw, _vh, _rot, err_msg = extract_video_frame_and_duration(source_path, temp_frame_path)
            if ok:
                process_path = temp_frame_path
                extracted_video_meta = (_vw, _vh, _rot)
            else:
                return {
                    "has_thumbnail": False,
                    "thumbnail_status": "failed",
                    "thumbnail_last_error": err_msg or "ffmpeg video extraction failed",
                    "duration_seconds": duration_seconds,
                }
        elif is_pdf:
            temp_frame_path = os.path.join(derived_dir, "extracted_pdf_p1.png")
            ok, err_msg = extract_pdf_first_page_image(source_path, temp_frame_path)
            if ok:
                process_path = temp_frame_path
            else:
                return {
                    "has_thumbnail": False,
                    "thumbnail_status": "failed",
                    "thumbnail_last_error": err_msg or "PDF page render failed",
                }

        # Open image with Pillow
        with Image.open(process_path) as raw_img:
            # Handle EXIF orientation
            img = ImageOps.exif_transpose(raw_img)
            if extracted_video_meta is not None:
                _vw, _vh, _rot = extracted_video_meta
                norm_rot = _rot % 360
                if norm_rot in (90, 270) and _vw and _vh and img.size == (_vw, _vh):
                    # ffmpeg did not autorotate legacy stream tag; transpose manually to match phone display orientation
                    img = img.rotate(-norm_rot, expand=True)
                elif norm_rot == 180 and _vw and _vh and img.size == (_vw, _vh):
                    img = img.rotate(180, expand=True)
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
            "thumbnail_last_error": str(e)[:500],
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

