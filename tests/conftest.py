import io
import json

import pytest
from reportlab.pdfgen.canvas import Canvas

WELLS = {
    "Repairs": "Broken pumps are repaired within a week. The mechanic brings the spare parts and changes the seals.",
    "Water Quality": "Samples are tested for bacteria and arsenic. Unsafe wells are closed until the next test.",
    "Costs": "Each household pays a monthly fee. The council buys new pumps from it and publishes the accounts.",
}
TRAVEL = {
    "Night Trains": "The sleeper leaves the capital at ten in the evening and reaches the coast before breakfast.",
    "Beaches": "The sand is white and the sea is warm from June on. Children can swim safely in the bay.",
    "Food": "Fishermen sell their catch at the harbour, and small kitchens grill it while you wait.",
}


def make_pdf(title, sections, password=None):
    target = io.BytesIO()
    canvas = Canvas(target, pagesize=(600, 800), encrypt=password)
    canvas.setFont("Helvetica-Bold", 22)
    canvas.drawString(60, 740, title)
    top = 700
    for heading, text in sections.items():
        canvas.setFont("Helvetica-Bold", 14)
        canvas.drawString(60, top, heading)
        canvas.setFont("Times-Roman", 10)
        for sentence in text.split(". "):
            top -= 20
            canvas.drawString(60, top, sentence.rstrip(".") + ".")
        top -= 45
    canvas.save()
    return target.getvalue()


@pytest.fixture(scope="session")
def encoder():
    from section_ranking import Encoder  # the tests of the page run without onnxruntime

    return Encoder()


@pytest.fixture
def collection(tmp_path):
    """A folder in the form of the hackathon: input file and PDFs."""
    (tmp_path / "wells.pdf").write_bytes(make_pdf("Village Wells", WELLS))
    (tmp_path / "travel.pdf").write_bytes(make_pdf("The Coast by Train", TRAVEL))
    question = {
        "persona": {"role": "Health inspector"},
        "job_to_be_done": {"task": "Find out whether the drinking water makes people ill"},
    }
    (tmp_path / "challenge1b_input.json").write_text(json.dumps(question), encoding="utf-8")
    return tmp_path
