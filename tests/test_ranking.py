from section_ranking import Section, best_first, passages_of
from section_ranking.ranking import LONGEST_PASSAGE


def section(text, title="Repairs"):
    return Section("wells.pdf", title, 1, text)


def test_long_section_is_cut_between_sentences():
    sentence = "The mechanic changes the seals of the pump once a year in spring. "
    passages = passages_of(section(sentence * 30))

    assert len(passages) == 4
    assert all(len(passage.text.split()) <= LONGEST_PASSAGE and passage.text.endswith("spring.") for passage in passages)
    assert " ".join(passage.text for passage in passages) == (sentence * 30).strip()


def test_text_without_sentences_is_cut_between_words():
    words = [f"word{i}" for i in range(LONGEST_PASSAGE * 2 + 5)]
    passages = passages_of(section(" ".join(words)))

    assert [len(passage.text.split()) for passage in passages] == [LONGEST_PASSAGE, LONGEST_PASSAGE, 5]
    assert " ".join(passage.text for passage in passages).split() == words


def test_section_without_text_has_no_passage():
    assert passages_of(section(" \n ")) == []


def test_section_counts_as_much_as_its_best_passage():
    repairs, costs = section("Seals. Pumps."), section("Fees.", "Costs")
    passages = [*passages_of(repairs), *passages_of(section("More pumps.")), *passages_of(costs)]

    found = best_first(passages, [0.1, 0.3, 0.2])

    assert [(passage.text, score) for passage, score in found] == [("More pumps.", 0.3), ("Fees.", 0.2), ("Seals. Pumps.", 0.1)]


def test_passage_is_read_with_the_title_of_its_section():
    [passage] = passages_of(section("The mechanic comes on Monday."))

    assert passage.for_model == "Repairs. The mechanic comes on Monday."
