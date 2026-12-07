"""Pure helper utilities for Task P4 in-app viewers (Range, SRT->VTT, EXIF, ZIP, Office->PDF)."""

import os
import re
import shutil
import subprocess
from typing import Any, Dict, List, Optional, Tuple
import zipfile
from PIL import Image, ExifTags


def parse_http_range(
    range_header: Optional[str],
    file_size: int,
) -> Tuple[Optional[int], Optional[int], bool]:
    """
    Parses an HTTP Range header against file_size.
    Returns (start, end, is_unsatisfiable).
    If no valid Range header is present, returns (None, None, False).
    """
    if not range_header or not range_header.strip().lower().startswith("bytes="):
        return None, None, False

    if file_size <= 0:
        return None, None, True

    spec = range_header.strip()[6:].split(",", 1)[0].strip()
    if "-" not in spec:
        return None, None, False

    left, right = spec.split("-", 1)
    left = left.strip()
    right = right.strip()

    try:
        if left == "":
            # Suffix byte range: bytes=-N
            suffix_len = int(right)
            if suffix_len <= 0:
                return None, None, True
            start = max(0, file_size - suffix_len)
            end = file_size - 1
            return start, end, False

        start = int(left)
        if start < 0 or start >= file_size:
            return None, None, True

        end = int(right) if right != "" else file_size - 1
        end = min(end, file_size - 1)
        if end < start:
            return None, None, True
        return start, end, False
    except ValueError:
        return None, None, False


_SRT_TIME_RE = re.compile(r"(\d{2}:\d{2}:\d{2}),(\d{3})")


def srt_to_vtt(srt_text: str) -> str:
    """Converts SubRip (.srt) cue text into WebVTT (.vtt)."""
    normalized = (srt_text or "").lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    if normalized.strip().upper().startswith("WEBVTT"):
        return normalized
    converted = _SRT_TIME_RE.sub(r"\1.\2", normalized)
    return "WEBVTT\n\n" + converted.strip() + "\n"


def _rational_to_float(val: Any) -> Optional[float]:
    try:
        if isinstance(val, tuple) and len(val) == 2:
            num, den = val
            return float(num) / float(den) if den else None
        return float(val)
    except Exception:
        return None


def _dms_to_decimal(dms: Any, ref: Optional[str]) -> Optional[float]:
    try:
        if not dms or len(dms) < 3:
            return None
        d = _rational_to_float(dms[0]) or 0.0
        m = _rational_to_float(dms[1]) or 0.0
        s = _rational_to_float(dms[2]) or 0.0
        deg = d + (m / 60.0) + (s / 3600.0)
        if ref and str(ref).upper() in ("S", "W"):
            deg = -deg
        return round(deg, 6)
    except Exception:
        return None


def extract_exif_details(image_path: str) -> Dict[str, Any]:
    """Extracts safe photographic EXIF metadata (camera, lens, ISO, exposure, GPS) using Pillow."""
    out: Dict[str, Any] = {}
    if not image_path or not os.path.exists(image_path):
        return out
    try:
        with Image.open(image_path) as img:
            out["width"] = img.width
            out["height"] = img.height
            exif = img.getexif()
            if not exif:
                return out

            named = {ExifTags.TAGS.get(k, k): v for k, v in exif.items()}
            try:
                sub_ifd = exif.get_ifd(0x8769)
                for k, v in (sub_ifd or {}).items():
                    named[ExifTags.TAGS.get(k, k)] = v
            except Exception:
                pass

            make = str(named.get("Make") or "").strip()
            model = str(named.get("Model") or "").strip()
            if make or model:
                out["camera"] = f"{make} {model}".strip() if make and not model.startswith(make) else (model or make)
            lens = str(named.get("LensModel") or "").strip()
            if lens:
                out["lens"] = lens

            iso = named.get("ISOSpeedRatings") or named.get("PhotographicSensitivity")
            if isinstance(iso, (tuple, list)) and iso:
                iso = iso[0]
            if iso is not None:
                out["iso"] = int(iso) if str(iso).isdigit() else iso

            exp = _rational_to_float(named.get("ExposureTime"))
            if exp and exp > 0:
                out["exposure_time"] = f"1/{round(1/exp)} s" if exp < 1 else f"{round(exp, 2)} s"

            fnum = _rational_to_float(named.get("FNumber"))
            if fnum and fnum > 0:
                out["f_number"] = f"f/{round(fnum, 1)}"

            fl = _rational_to_float(named.get("FocalLength"))
            if fl and fl > 0:
                out["focal_length"] = f"{round(fl, 1)} mm"

            dt = named.get("DateTimeOriginal") or named.get("DateTime")
            if dt:
                out["exif_taken_at"] = str(dt).strip()

            try:
                gps_ifd = exif.get_ifd(0x8825)
                if gps_ifd:
                    gps_named = {ExifTags.GPSTAGS.get(k, k): v for k, v in gps_ifd.items()}
                    lat = _dms_to_decimal(gps_named.get("GPSLatitude"), gps_named.get("GPSLatitudeRef"))
                    lon = _dms_to_decimal(gps_named.get("GPSLongitude"), gps_named.get("GPSLongitudeRef"))
                    if lat is not None and lon is not None:
                        out["gps_lat"] = lat
                        out["gps_lon"] = lon
                        out["gps_label"] = f"{lat:.4f}, {lon:.4f}"
            except Exception:
                pass
    except Exception:
        pass
    return out


def read_zip_directory(zip_path: str, max_entries: int = 500) -> Dict[str, Any]:
    """Reads central directory entries of a ZIP archive read-only."""
    entries: List[Dict[str, Any]] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        infos = zf.infolist()
        total = len(infos)
        for info in infos[:max_entries]:
            entries.append({
                "name": info.filename,
                "size": int(info.file_size or 0),
                "compressed_size": int(info.compress_size or 0),
                "is_dir": bool(info.is_dir()),
            })
        return {
            "entries": entries,
            "total_entries": total,
            "truncated": total > max_entries,
        }


def convert_office_to_pdf(input_path: str, output_dir: str) -> Tuple[bool, Optional[str], Optional[str]]:
    """Optionally converts an Office file to PDF using LibreOffice headless."""
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        return False, None, "LibreOffice not installed on server"
    os.makedirs(output_dir, exist_ok=True)
    try:
        res = subprocess.run(
            [soffice, "--headless", "--convert-to", "pdf", "--outdir", output_dir, input_path],
            capture_output=True,
            text=True,
            timeout=45,
        )
        base = os.path.splitext(os.path.basename(input_path))[0]
        expected = os.path.join(output_dir, f"{base}.pdf")
        if res.returncode == 0 and os.path.exists(expected) and os.path.getsize(expected) > 0:
            return True, expected, None
        return False, None, res.stderr.strip() or "Conversion produced no PDF"
    except Exception as exc:
        return False, None, str(exc)
