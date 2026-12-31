"""The six guides of NIST that questions.json asks about. They lie in documents/ under their original names."""

import json
from pathlib import Path

ROOT = Path(__file__).parent.parent
QUESTIONS = Path(__file__).with_name("questions.json")


def read_questions():
    """The content of questions.json, and the file of each document in it."""
    content = json.loads(QUESTIONS.read_text(encoding="utf-8"))
    return content, {key: ROOT / "documents" / url.rsplit("/", 1)[1] for key, url in content["documents"].items()}
