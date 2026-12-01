import os
import sys
import base64

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
os.chdir(BASE_DIR)

from app.database import SessionLocal
from app.models.file import File

derived_dir = os.path.join(BASE_DIR, "data", "derived")
count = 0

with SessionLocal() as db:
    files = db.query(File).filter(File.tiny_data_uri == None).all()
    print("Checking files without tiny_data_uri:", len(files))
    for f in files:
        tiny_path = os.path.join(derived_dir, f.id, "tiny.webp")
        if os.path.exists(tiny_path):
            with open(tiny_path, "rb") as tf:
                data = tf.read()
                if data:
                    b64_str = base64.b64encode(data).decode("ascii")
                    f.tiny_data_uri = f"data:image/webp;base64,{b64_str}"
                    count += 1
    db.commit()

print(f"Successfully backfilled tiny_data_uri for {count} files.")
