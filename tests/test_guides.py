"""The guides of the web page were read and encoded on one computer and lie in site/guides/. Do they still fit the code?"""

import json

import numpy as np
from encode_guides import TARGET, read_guides
from section_ranking import passages_of

HINT = "run python scripts/encode_guides.py"


def test_page_has_the_guides_as_the_engine_reads_them_now():
    about = json.loads((TARGET / "guides.json").read_text(encoding="utf-8"))

    assert about["documents"] == read_guides()[1], HINT


def test_vectors_are_those_of_the_model(encoder):
    """They are not equal on every processor: the 8-bit model reacts to differences in the last digits."""
    about = json.loads((TARGET / "guides.json").read_text(encoding="utf-8"))
    vectors = np.fromfile(TARGET / "vectors.i8", dtype=np.int8).reshape(-1, about["vectorSize"]).astype(np.float32)
    passages = [passage.for_model for section in read_guides()[0] for passage in passages_of(section)]
    texts = passages + [f"{example['persona']}. {example['task']}" for example in about["examples"]]
    assert len(vectors) == len(texts), HINT

    some = slice(None, None, 25)
    now = encoder.encode(texts[some])
    alike = (now * vectors[some]).sum(axis=1) / np.linalg.norm(vectors[some], axis=1)
    assert alike.min() > 0.98, HINT