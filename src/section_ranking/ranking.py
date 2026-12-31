"""Cuts sections into passages and puts the sections in order. The web page uses this file too, so it needs no package."""

import re
from dataclasses import dataclass

LONGEST_PASSAGE = 120  # words. The model reads at most 256 tokens, and longer texts blur its answer.


@dataclass(frozen=True, slots=True)
class Section:
    document: str
    title: str
    page: int
    text: str


@dataclass(frozen=True, slots=True)
class Passage:
    section: Section
    text: str

    @property
    def for_model(self):
        """The passage as the model reads it: a passage alone often doesn't say what it is about."""
        return f"{self.section.title}. {self.text}"


def sections_of(name, document):
    """The sections of an outline. Text above the first heading goes by the title or the name of the file."""
    return [
        Section(name, section["title"] or name.removesuffix(".pdf"), section["page"], section["text"])
        for section in document.sections
    ]


def passages_of(section):
    """Cut the text of a section between sentences, or between words where a sentence is too long."""
    passages, words = [], []
    for sentence in re.split(r"(?<=[.!?।。])\s+|\n", section.text):
        new = sentence.split()
        if words and len(words) + len(new) > LONGEST_PASSAGE:
            passages.append(words)
            words = []
        words = words + new
        while len(words) > LONGEST_PASSAGE:
            passages.append(words[:LONGEST_PASSAGE])
            words = words[LONGEST_PASSAGE:]
    if words:
        passages.append(words)
    return [Passage(section, " ".join(passage)) for passage in passages]


def best_first(passages, scores):
    """Return (passage, score) for each section, best first. A section counts as much as its best passage."""
    best = {}
    for passage, score in zip(passages, scores, strict=True):
        if passage.section not in best or score > best[passage.section][1]:
            best[passage.section] = passage, score
    return sorted(best.values(), key=lambda found: -found[1])
