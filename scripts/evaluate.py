"""Measures how often the right section comes first, on public documents.

python scripts/evaluate.py [--collections FOLDER] [--model-file model.onnx --model-folder FOLDER] [--verbose]

1. 36 questions on six documents of NIST (questions.json).
2. With --collections: the three example collections of the hackathon (folder "Challenge_1b"), which name
   five expected sections each.

Three ways are compared: passages with their title (this package), whole sections without title, and a
search for the words of the question (BM25).
"""

import argparse
import json
import math
import platform
import re
from collections import Counter
from pathlib import Path

from documents import read_questions
from pdf_outline import extract_outline
from section_ranking import Encoder, best_first, passages_of, sections_of


def words(text):
    return re.findall(r"\w+", text.lower())


def processor():
    """The name of the processor. The 8-bit model gives slightly other numbers on others, so it belongs to each result."""
    about = Path("/proc/cpuinfo")
    names = re.findall(r"model name\s*: (.+)", about.read_text()) if about.exists() else []
    return names[0] if names else platform.processor()


class ByPassages:
    name = "passages with title"

    def __init__(self, sections, encoder):
        self.encoder = encoder
        self.passages = [passage for section in sections for passage in passages_of(section)]
        self.vectors = encoder.encode([passage.for_model for passage in self.passages])

    def order(self, question):
        scores = self.vectors @ self.encoder.encode([question])[0]
        return [passage.section for passage, _ in best_first(self.passages, scores.tolist())]


class ByWholeSections:
    name = "whole sections"

    def __init__(self, sections, encoder):
        self.encoder = encoder
        self.sections = sections
        self.vectors = encoder.encode([section.text for section in sections])

    def order(self, question):
        scores = self.vectors @ self.encoder.encode([question])[0]
        return [self.sections[i] for i in (-scores).argsort(kind="stable")]


class ByWords:
    name = "search for words"

    def __init__(self, sections, _):
        self.sections = sections
        self.counts = [Counter(words(f"{section.title} {section.text}")) for section in sections]
        self.length = sum(count.total() for count in self.counts) / len(sections)
        self.in_sections = Counter(word for count in self.counts for word in count)

    def score(self, count, question):
        total = 0
        for word in set(words(question)) & count.keys():
            rare = math.log(1 + (len(self.sections) - self.in_sections[word] + 0.5) / (self.in_sections[word] + 0.5))
            total += rare * count[word] * 2.2 / (count[word] + 1.2 * (0.25 + 0.75 * count.total() / self.length))
        return total

    def order(self, question):
        scores = [self.score(count, question) for count in self.counts]
        return [section for _, section in sorted(zip(scores, self.sections), key=lambda pair: -pair[0])]


METHODS = (ByPassages, ByWholeSections, ByWords)


def is_wanted(section, document, labels):
    return section.document == document and any(section.title.startswith((f"{label} ", f"{label}:")) for label in labels)


def judge_questions(encoder, verbose):
    content, files = read_questions()
    sections = [section for name, path in files.items() for section in sections_of(name, extract_outline(path))]
    print(f"{len(content['questions'])} questions, {len(files)} documents, {len(sections)} sections, on {processor()}")
    print(f"{'':22}{'first':>8}{'top 3':>8}{'top 5':>8}{'mean 1/rank':>14}")
    for method in METHODS:
        ranker = method(sections, encoder)
        ranks = []
        for persona, task, document, labels in content["questions"]:
            order = ranker.order(f"{persona}. {task}")
            rank = next(i for i, section in enumerate(order, 1) if is_wanted(section, document, labels))
            ranks.append(rank)
            if verbose and method is ByPassages:
                print(f"  {rank:3}  {task}  ->  {order[0].document}: {order[0].title}")
        shares = "".join(f"{sum(rank <= top for rank in ranks):8}" for top in (1, 3, 5))
        print(f"{method.name:22}{shares}{sum(1 / rank for rank in ranks) / len(ranks):14.2f}")


def judge_collections(folder, encoder, verbose):
    def plain(text):
        return " ".join(words(text))

    for path in sorted(folder.glob("*/challenge1b_output.json")):
        question = json.loads(path.with_name("challenge1b_input.json").read_text(encoding="utf-8"))
        expected = json.loads(path.read_text(encoding="utf-8"))["extracted_sections"]
        sections = []
        for pdf in sorted(path.parent.rglob("*.pdf")):
            sections += sections_of(pdf.name, extract_outline(pdf))
        wanted = {(entry["document"], plain(entry["section_title"])) for entry in expected}
        known = {(section.document, plain(section.title)) for section in sections}
        print(f"\n{path.parent.name}: {len(sections)} sections, {len(wanted & known)} of {len(wanted)} expected ones among them")
        for method in METHODS:
            order = method(sections, encoder).order(f"{question['persona']['role']}. {question['job_to_be_done']['task']}")
            keys = [(section.document, plain(section.title)) for section in order]
            print(f"{method.name:22}{len(wanted & set(keys[:5]))} in the top 5, {len(wanted & set(keys[:10]))} in the top 10")
            if verbose and method is ByPassages:
                for section in order[:5]:
                    print(f"  {'*' if (section.document, plain(section.title)) in wanted else ' '} {section.document}: {section.title}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--collections", type=Path)
    parser.add_argument("--model-folder", type=Path)
    parser.add_argument("--model-file")
    parser.add_argument("--verbose", action="store_true")
    options = parser.parse_args()
    settings = {"folder": options.model_folder, "file_name": options.model_file}
    encoder = Encoder(**{key: value for key, value in settings.items() if value})
    judge_questions(encoder, options.verbose)
    if options.collections:
        judge_collections(options.collections, encoder, options.verbose)
