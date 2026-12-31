import numpy as np
import pytest

from section_ranking import Encoder


def test_same_meaning_is_closer_than_the_same_words(encoder):
    question, answer, same_words = encoder.encode([
        "How do I get my money back?",
        "Refunds are paid within ten days.",
        "How do I get to the back of the house?",
    ])

    assert question @ answer > question @ same_words


def test_vector_does_not_depend_on_the_other_texts(encoder):
    alone = encoder.encode(["The pump is broken."])[0]
    beside_a_long_one = encoder.encode(["The pump is broken.", "Water samples were kept on ice. " * 60])[0]

    assert np.array_equal(alone, beside_a_long_one)
    assert np.linalg.norm(alone) == pytest.approx(1)


def test_text_beyond_256_tokens_is_cut(encoder):
    long = "well " * 300

    assert np.array_equal(*encoder.encode([long, long + "elephant"]))


def test_missing_model_names_the_script(tmp_path):
    with pytest.raises(FileNotFoundError, match="get_model.py"):
        Encoder(tmp_path)
