"""Reads and encodes the six guides and the questions for the web page, into site/guides/.

python scripts/get_model.py && python scripts/encode_guides.py

The result lies in the repository and is not made anew when the page is built: the 8-bit model gives slightly other
numbers on other processors, and the page would show another ranking than the README. Run this after every change of
the outline engine, ranking.py, the guides or questions.json. tests/test_guides.py notices if that was forgotten.
"""

import datetime
import json
import sys

import numpy as np

from documents import ROOT, read_questions
from evaluate import ByPassages, is_wanted, processor
from pdf_outline import extract_outline
from section_ranking import Encoder, best_first, sections_of

sys.path.insert(0, str(ROOT / "site"))
from browser import for_page  # noqa: E402

TARGET = ROOT / "site" / "guides"
GUIDES = {
    "csf": ("NIST CSWP 29", "Cybersecurity Framework 2.0"),
    "zero-trust": ("NIST SP 800-207", "Zero Trust Architecture"),
    "incidents": ("NIST SP 800-61r3", "Incident Response"),
    "containers": ("NIST SP 800-190", "Application Container Security"),
    "ai": ("NIST AI 100-1", "AI Risk Management Framework"),
    "identity": ("NIST SP 800-63-4", "Digital Identity Guidelines"),
}
EXAMPLES = [  # the questions that the page shows first, before the others of questions.json. The last one is a miss.
    "Keep passwords and keys out of container images",
    "Find out what happens if an attacker steals an employee's password",
    "Check an AI system for discrimination against groups of people",
    "Avoid being locked in to one vendor of security products",
]


def read_guides():
    """Return the sections of all guides, and the guides in the form in which the page gets them."""
    content, files = read_questions()
    sections, guides = [], []
    for key, path in files.items():
        outline = extract_outline(path)
        sections += sections_of(key, outline)
        document = for_page(key, outline)
        del document["forModel"]
        name, title = GUIDES[key]
        guides.append({"name": name, "title": title, "url": content["documents"][key], **document})
    return sections, guides


def rounded(vectors):
    """The vectors as the page gets them, with 8 bits for each number."""
    return (vectors * 127 / np.abs(vectors).max()).round().astype(np.int8)


def encode_guides():
    questions = read_questions()[0]["questions"]
    questions.sort(key=lambda question: EXAMPLES.index(question[1]) if question[1] in EXAMPLES else len(EXAMPLES))
    sections, guides = read_guides()
    encoder = Encoder()
    ranker = ByPassages(sections, encoder)
    vectors = rounded(np.concatenate([ranker.vectors, encoder.encode([f"{persona}. {task}" for persona, task, *_ in questions])]))

    examples = []
    passages, asked = np.split(vectors.astype(int), [len(ranker.passages)])
    for (persona, task, key, labels), question in zip(questions, asked, strict=True):
        order = [passage.section for passage, _ in best_first(ranker.passages, (passages @ question).tolist())]
        rank, right = next((i, section) for i, section in enumerate(order, 1) if is_wanted(section, key, labels))
        examples.append({"persona": persona, "task": task, "right": {"title": right.title, "rank": rank}})

    TARGET.mkdir(exist_ok=True)
    (TARGET / "vectors.i8").write_bytes(vectors.tobytes())
    encoded = {"date": datetime.date.today().isoformat(), "processor": processor()}
    about = {"encoded": encoded, "vectorSize": vectors.shape[1], "examples": examples, "documents": guides}
    (TARGET / "guides.json").write_text(json.dumps(about, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    places = [example["right"]["rank"] for example in examples]
    print(f"{len(passages)} passages, {len(places)} questions, right section first {places.count(1)} times, on {encoded['processor']}")


if __name__ == "__main__":
    encode_guides()