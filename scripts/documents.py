"""The public documents behind questions.json. Downloads them once into .cache/ and checks them."""

import hashlib
import urllib.request
from pathlib import Path

QUESTIONS = Path(__file__).with_name("questions.json")
CACHE = Path(__file__).parent.parent / ".cache" / "documents"


def download(url, sha256):
    path = CACHE / f"{sha256[:16]}.pdf"
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url, timeout=120) as response:
            path.write_bytes(response.read())
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha256:
        raise SystemExit(f"{url} has changed, its checksum doesn't match")
    return path