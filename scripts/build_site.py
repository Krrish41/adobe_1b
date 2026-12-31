"""Builds the web page into _site: page, engines, model, and six guides that are read and encoded beforehand.

python scripts/get_model.py && python scripts/build_site.py

The parts of the engines are downloaded once into .cache/ and checked.
"""

import hashlib
import json
import shutil
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
import pdf_outline
from pdf_outline import extract_outline

import documents
from evaluate import ByPassages, is_wanted
from section_ranking import Encoder, ranking, sections_of
from section_ranking.encoder import MODEL

ROOT = Path(__file__).parent.parent
SITE = ROOT / "site"
sys.path.insert(0, str(SITE))
from browser import for_page  # noqa: E402

PYODIDE = (
    "https://registry.npmjs.org/pyodide/-/pyodide-314.0.8.tgz",
    "9a52704e0ae5b07aaacb8e4fed9f1658e8024694a078695ea45ac79dee4cefcb",
)
PYODIDE_FILES = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]
ENGINES = {
    "https://files.pythonhosted.org/packages/7d/20/0311a18007bf108e23c35ebe4701c580183bc3a870111be162bf917117cd/"
    "pypdfium2-5.16.1-py3-none-pyemscripten_2026_0_wasm32.whl":
        "6ab3e96d6b0607ac50c10a02a28bdd1ed40480fc94c14077aa08b1a6300597aa",
    "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.mjs":
        "c21d9c326d453a4a61398270c804d5979e118540597cb0c07f7b3d64e6098234",
    "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.mjs":
        "30ed0b5cd1182ede931fea448afb567d4dc705ec957af09f108a2be5f770dac3",
    "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm":
        "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d",
    "https://cdn.jsdelivr.net/npm/@huggingface/tokenizers@0.3.0/dist/tokenizers.min.mjs":
        "4878884d45fb48400e0cdb3c9ba1af906ea737260c7beda874aaae3b3490edd6",
}
GUIDES = {
    "csf": ("NIST CSWP 29", "Cybersecurity Framework 2.0"),
    "zero-trust": ("NIST SP 800-207", "Zero Trust Architecture"),
    "incidents": ("NIST SP 800-61r3", "Incident Response"),
    "containers": ("NIST SP 800-190", "Application Container Security"),
    "ai": ("NIST AI 100-1", "AI Risk Management Framework"),
    "identity": ("NIST SP 800-63-4", "Digital Identity Guidelines"),
}
EXAMPLES = [  # from questions.json. The last one shows a miss.
    "Keep passwords and keys out of container images",
    "Find out what happens if an attacker steals an employee's password",
    "Check an AI system for discrimination against groups of people",
    "Avoid being locked in to one vendor of security products",
]


def download(url, sha256):
    path = ROOT / ".cache" / "site" / url.rsplit("/", 1)[1]
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(url, timeout=120) as response:
            path.write_bytes(response.read())
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha256:
        path.unlink()
        raise SystemExit(f"build_site.py: {url} doesn't have the expected checksum")
    return path


def add_engines(folder):
    folder.mkdir()
    with tarfile.open(download(*PYODIDE)) as package:
        for name in PYODIDE_FILES:
            (folder / name).write_bytes(package.extractfile(f"package/{name}").read())
    for url, sha256 in ENGINES.items():
        shutil.copy(download(url, sha256), folder)
    for path in MODEL.iterdir():
        shutil.copy(path, folder)
    with zipfile.ZipFile(folder / "reader.zip", "w", zipfile.ZIP_DEFLATED) as packed:
        packed.write(SITE / "browser.py", "browser.py")
        packed.writestr("section_ranking/__init__.py", "")  # the real one needs onnxruntime
        packed.write(ranking.__file__, "section_ranking/ranking.py")
        for path in sorted(Path(pdf_outline.__file__).parent.glob("*.py")):
            packed.write(path, f"pdf_outline/{path.name}")


def add_guides(folder):
    """Write the guides as the page gets them, with one vector of 8-bit numbers per passage and example."""
    folder.mkdir()
    content = json.loads(documents.QUESTIONS.read_text(encoding="utf-8"))
    outlines = {key: extract_outline(documents.download(url, sha256)) for key, (url, sha256) in content["documents"].items()}
    guides = []
    for key, outline in outlines.items():
        name, title = GUIDES[key]
        document = for_page(key, outline)
        del document["forModel"]
        guides.append({"name": name, "title": title, "url": content["documents"][key][0], **document})

    encoder = Encoder()
    ranker = ByPassages([section for key, outline in outlines.items() for section in sections_of(key, outline)], encoder)
    examples = []
    for persona, task, key, labels in content["questions"]:
        if task in EXAMPLES:
            order = ranker.order(f"{persona}. {task}")
            rank, right = next((i, section) for i, section in enumerate(order, 1) if is_wanted(section, key, labels))
            examples.append({"persona": persona, "task": task, "right": {"title": right.title, "rank": rank}})
    examples.sort(key=lambda example: EXAMPLES.index(example["task"]))

    questions = encoder.encode([f"{example['persona']}. {example['task']}" for example in examples])
    vectors = np.concatenate([ranker.vectors, questions])
    (folder / "vectors.bin").write_bytes((vectors * 127 / np.abs(vectors).max()).round().astype(np.int8).tobytes())
    about = {
        "vectorSize": vectors.shape[1],
        "modelSize": (MODEL / "model_quint8_avx2.onnx").stat().st_size,
        "examples": examples,
        "documents": guides,
    }
    (folder / "guides.json").write_text(json.dumps(about, ensure_ascii=False), encoding="utf-8")


def build(target):
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(SITE, target, ignore=shutil.ignore_patterns("browser.py", "__pycache__"))
    add_engines(target / "engine")
    add_guides(target / "guides")
    files = [path for path in target.rglob("*") if path.is_file()]
    print(f"{len(files)} files, {sum(path.stat().st_size for path in files) / 1e6:.1f} MB in {target}")


if __name__ == "__main__":
    build(ROOT / "_site")
