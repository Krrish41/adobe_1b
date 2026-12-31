import json

import pytest

from section_ranking import InputError, rank_collection
from section_ranking.cli import main


def test_section_that_answers_the_question_comes_first(collection, encoder):
    result = rank_collection(collection, encoder, top=3)

    assert result["metadata"]["input_documents"] == ["travel.pdf", "wells.pdf"]
    assert result["metadata"]["persona"] == "Health inspector"
    assert [entry["importance_rank"] for entry in result["extracted_sections"]] == [1, 2, 3]
    first = result["extracted_sections"][0]
    assert (first["document"], first["section_title"], first["page_number"]) == ("wells.pdf", "Water Quality", 1)
    assert "bacteria and arsenic" in result["subsection_analysis"][0]["refined_text"]


def test_only_the_named_documents_in_the_folder_pdfs_are_read(collection, encoder):
    question = json.loads((collection / "challenge1b_input.json").read_text(encoding="utf-8"))
    question["documents"] = [{"filename": "travel.pdf", "title": "Travel"}]
    (collection / "challenge1b_input.json").write_text(json.dumps(question), encoding="utf-8")
    (collection / "PDFs").mkdir()
    for name in ("travel.pdf", "wells.pdf"):
        (collection / name).rename(collection / "PDFs" / name)

    result = rank_collection(collection, encoder)

    assert {entry["document"] for entry in result["extracted_sections"]} == {"travel.pdf"}


def test_broken_pdf_is_named_and_the_others_are_ranked(collection, encoder):
    (collection / "broken.pdf").write_bytes(b"not a PDF at all")
    warnings = []

    result = rank_collection(collection, encoder, warn=warnings.append)

    assert result["extracted_sections"]
    assert len(warnings) == 1 and warnings[0].startswith("broken.pdf: ")


@pytest.mark.parametrize(
    "content, message",
    [
        ("not json", "expected form"),
        ('{"persona": {"role": "Cook"}}', "expected form"),
        ('{"persona": {"role": "Cook"}, "job_to_be_done": {"task": "Cook"}, "documents": [{"filename": "gone.pdf"}]}', "gone.pdf"),
    ],
    ids=["no-json", "no-task", "missing-pdf"],
)
def test_wrong_input_file_is_explained(collection, encoder, content, message):
    (collection / "challenge1b_input.json").write_text(content, encoding="utf-8")

    with pytest.raises(InputError, match=message):
        rank_collection(collection, encoder)


def test_command_ranks_every_folder_and_reports_the_bad_one(collection, tmp_path_factory, capsys):
    root = tmp_path_factory.mktemp("collections")
    collection.rename(root / "Collection 1")
    (root / "Collection 2").mkdir()
    (root / "Collection 2" / "persona_job.json").write_text("{}", encoding="utf-8")
    output = root / "output"

    assert main([str(root), str(output), "--top", "2"]) == 1

    written = json.loads((output / "Collection 1" / "challenge1b_output.json").read_text(encoding="utf-8"))
    assert len(written["extracted_sections"]) == 2
    assert not (output / "Collection 2").exists()
    assert "persona_job.json" in capsys.readouterr().err


def test_command_without_input_file(tmp_path, capsys):
    assert main([str(tmp_path), str(tmp_path / "output")]) == 1
    assert "no challenge1b_input.json" in capsys.readouterr().err
