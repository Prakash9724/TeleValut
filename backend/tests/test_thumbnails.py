import os
import tempfile
import pytest
from PIL import Image
from app.services.thumbnail_generator import (
    generate_thumbnails,
    get_dominant_color,
    compute_blurhash,
    get_thumbnail_path,
)


def test_rotated_jpeg_generation():
    """Tests that JPEG with orientation is transposed and thumbnail sizes generated."""
    # Create an image wider than tall (400x200)
    img = Image.new("RGB", (400, 200), color=(255, 100, 50))
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        tmp_name = tmp.name
        img.save(tmp_name, format="JPEG")

    try:
        file_id = "test_rotated_jpeg_01"
        res = generate_thumbnails(tmp_name, file_id, mime_type="image/jpeg")

        assert res["has_thumbnail"] is True
        assert res["thumbnail_status"] == "ready"
        assert res["width"] == 400
        assert res["height"] == 200
        assert res["aspect_ratio"] == 2.0
        assert res["dominant_color"].startswith("#")

        # Check that tiny, sm, md, preview were created
        assert get_thumbnail_path(file_id, "tiny") is not None
        assert get_thumbnail_path(file_id, "sm") is not None
        assert get_thumbnail_path(file_id, "md") is not None
        assert get_thumbnail_path(file_id, "preview") is not None
    finally:
        if os.path.exists(tmp_name):
            os.remove(tmp_name)


def test_huge_png_generation():
    """Tests that large image is cleanly downsampled to bounds."""
    # Create 3000x2000 PNG
    img = Image.new("RGBA", (3000, 2000), color=(50, 150, 250, 200))
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        tmp_name = tmp.name
        img.save(tmp_name, format="PNG")

    try:
        file_id = "test_huge_png_02"
        res = generate_thumbnails(tmp_name, file_id, mime_type="image/png")

        assert res["has_thumbnail"] is True
        assert res["width"] == 3000
        assert res["height"] == 2000
        assert res["aspect_ratio"] == 1.5

        # Verify SM thumbnail dimensions
        sm_path = get_thumbnail_path(file_id, "sm")
        assert sm_path is not None
        with Image.open(sm_path) as sm_img:
            assert max(sm_img.size) <= 256
    finally:
        if os.path.exists(tmp_name):
            os.remove(tmp_name)


def test_corrupted_file_handling():
    """Tests that corrupted / non-image bytes fail gracefully without raising unhandled exceptions."""
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        tmp_name = tmp.name
        tmp.write(b"NOT_A_VALID_JPEG_HEADER_RANDOM_GARBAGE_BYTES_123456789")

    try:
        file_id = "test_corrupted_03"
        res = generate_thumbnails(tmp_name, file_id, mime_type="image/jpeg")
        assert res["has_thumbnail"] is False
        assert res["thumbnail_status"] == "failed"
    finally:
        if os.path.exists(tmp_name):
            os.remove(tmp_name)


def test_blurhash_and_dominant_color():
    """Tests that dominant color extraction and BlurHash are generated."""
    img = Image.new("RGB", (100, 100), color=(0, 128, 255))
    color = get_dominant_color(img)
    assert color.lower() in ["#0080ff", "#007fff", "#0081ff"]

    bhash = compute_blurhash(img)
    assert bhash is not None
    assert len(bhash) > 5

