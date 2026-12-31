"""Ranks the sections of a folder of PDFs for one person and task, in the format of the hackathon."""

import json
from datetime import UTC, datetime
from pathlib import Path

from pdf_outline import PdfError, extract_outline

from .ranking import best_first, passages_of, sections_of

INPUT_NAMES = ("challenge1b_input.json", "persona_job.json")


class InputError(Exception):
    """The folder can't be ranked. The text says why."""


def find_input(folder):
    return next((folder / name for name in INPUT_NAMES if (folder / name).exists()), None)


def rank_collection(folder, encoder, top=5, warn=print):
    """Return the ranking of one folder as a dictionary. `warn` gets a line for each PDF that can't be read."""
    folder = Path(folder)
    persona, task, documents = _read_input(folder)
    sections = []
    for path in documents:
        try:
            sections += sections_of(path.name, extract_outline(path))
        except PdfError as error:
            warn(f"{path.name}: {error}")
    passages = [passage for section in sections for passage in passages_of(section)]
    if not passages:
        raise InputError(f"no text in the PDFs of {folder}")
    question = encoder.encode([f"{persona}. {task}"])[0]
    scores = encoder.encode([passage.for_model for passage in passages]) @ question
    ranked = [passage for passage, _ in best_first(passages, scores.tolist())[:top]]
    return {
        "metadata": {
            "input_documents": [path.name for path in documents],
            "persona": persona,
            "job_to_be_done": task,
            "processing_timestamp": datetime.now(UTC).isoformat(timespec="seconds"),
        },
        "extracted_sections": [
            {
                "document": passage.section.document,
                "section_title": passage.section.title,
                "importance_rank": rank,
                "page_number": passage.section.page,
            }
            for rank, passage in enumerate(ranked, start=1)
        ],
        "subsection_analysis": [
            {
                "document": passage.section.document,
                "refined_text": passage.text,
                "page_number": passage.section.page,
            }
            for passage in ranked
        ],
    }



def _read_input(folder):
    path = find_input(folder)
    if path is None:
        raise InputError(f"{folder} has no {' or '.join(INPUT_NAMES)}")
    try:
        content = json.loads(path.read_text(encoding="utf-8"))
        persona, task = content["persona"]["role"], content["job_to_be_done"]["task"]
        names = [document["filename"] for document in content.get("documents", [])]
    except (ValueError, KeyError, TypeError) as error:
        raise InputError(f"{path} doesn't have the expected form: {error!r}") from error
    pdfs = folder / "PDFs" if (folder / "PDFs").is_dir() else folder
    documents = [pdfs / name for name in names] or sorted(pdfs.glob("*.pdf"))
    missing = [document.name for document in documents if not document.exists()]
    if missing:
        raise InputError(f"{pdfs} doesn't contain {', '.join(missing)}")
    if not documents:
        raise InputError(f"no PDF in {pdfs}")
    return persona, task, documents
