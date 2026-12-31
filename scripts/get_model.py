"""Downloads all-MiniLM-L6-v2 (Apache-2.0) in a fixed version and checks it.

python scripts/get_model.py

The files go into the package, so that the program itself never needs the network.
"""

import hashlib
import urllib.request
from pathlib import Path

SOURCE = "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
FILES = {
    "onnx/model_quint8_avx2.onnx": "b941bf19f1f1283680f449fa6a7336bb5600bdcd5f84d10ddc5cd72218a0fd21",
    "tokenizer.json": "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
}
TARGET = Path(__file__).parent.parent / "src" / "section_ranking" / "model"


def main():
    TARGET.mkdir(exist_ok=True)
    for name, sha256 in FILES.items():
        path = TARGET / Path(name).name
        if not path.exists():
            with urllib.request.urlopen(f"{SOURCE}/{name}", timeout=300) as response:
                path.write_bytes(response.read())
        if hashlib.sha256(path.read_bytes()).hexdigest() != sha256:
            path.unlink()
            raise SystemExit(f"get_model.py: {name} doesn't have the expected checksum")
        print(f"{path.name}, {path.stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
