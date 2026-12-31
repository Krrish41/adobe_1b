"""The Python side of the web page. reader-worker.js calls read()."""

import json

import pypdfium2 as pdfium
from pdf_outline.headings import outline_of
from pdf_outline.reader import PasswordError, PdfError, read_pages
from section_ranking.ranking import passages_of, sections_of


def read(name, data, report):
    """Return sections and passages of a PDF as JSON. `report` gets the number of pages read so far."""
    content = data.to_bytes()
    pages = []
    try:
        for page in read_pages(content):
            pages.append(page)
            if page.number == 1:
                count = len(pdfium.PdfDocument(content))
            if page.number % 5 == 0:
                report(page.number, count)
    except PasswordError:
        return json.dumps({"problem": "password"})
    except PdfError:
        return json.dumps({"problem": "unreadable"})
    if not pages:
        return json.dumps({"problem": "unreadable"})
    return json.dumps(for_page(name, outline_of(pages)))


def for_page(name, outline):
    """The form in which the page gets a document, also those that scripts/build_site.py has read before."""
    sections = sections_of(name, outline)
    passages = [(number, passage) for number, section in enumerate(sections) for passage in passages_of(section)]
    return {
        "pages": outline.pages,
        "sections": [{"title": section.title, "page": section.page} for section in sections],
        "passages": [{"section": number, "text": passage.text} for number, passage in passages],
        "forModel": [passage.for_model for _, passage in passages],
    }
