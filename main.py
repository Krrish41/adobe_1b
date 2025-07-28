import json
from pathlib import Path
from datetime import datetime
from pdf_parser import parse_documents
from relevance_model import load_model, embed_texts, cosine_similarity
from utils import save_json

def main():
    input_dir = Path("/app/input")
    output_dir = Path("/app/output")
    output_dir.mkdir(exist_ok=True, parents=True)

    persona_job_path = input_dir / "persona_job.json"
    if not persona_job_path.exists():
        print("persona_job.json not found in input folder")
        return

    persona_job = json.loads(persona_job_path.read_text(encoding="utf-8"))
    persona_text = persona_job.get("persona", {}).get("role", "")
    job_text = persona_job.get("job_to_be_done", {}).get("task", "")

    pdf_files = list(input_dir.glob("*.pdf"))
    if not pdf_files:
        print("No PDF files found in input folder")
        return

    print(f"Loaded persona: {persona_text}")
    print(f"Loaded job to be done: {job_text}")
    print(f"Found {len(pdf_files)} PDF files")

    document_sections = []
    for pdf_file in pdf_files:
        sections = parse_documents(pdf_file)
        for sec in sections:
            sec["document"] = pdf_file.name
        document_sections.extend(sections)

    print(f"Extracted {len(document_sections)} sections before ranking")

    if not document_sections:
        print("No sections extracted. Exiting.")
        return

    # Load embedding model
    model = load_model()

    query_text = persona_text + " " + job_text

    section_texts = [sec["text"] for sec in document_sections]
    section_embeddings = embed_texts(model, section_texts)
    query_emb = embed_texts(model, [query_text])[0]

    for idx, sec in enumerate(document_sections):
        sec["score"] = cosine_similarity(query_emb, section_embeddings[idx])

    ranked_sections = sorted(document_sections, key=lambda s: s["score"], reverse=True)

    for rank, sec in enumerate(ranked_sections, start=1):
        sec["importance_rank"] = rank

    output_json = {
        "metadata": {
            "input_documents": [pdf.name for pdf in pdf_files],
            "persona": persona_text,
            "job_to_be_done": job_text,
            "processing_timestamp": datetime.utcnow().isoformat()
        },
        "extracted_sections": [
            {
                "document": sec["document"],
                "section_title": sec["title"],
                "importance_rank": sec["importance_rank"],
                "page_number": sec["page"]
            }
            for sec in ranked_sections
        ],
        "subsection_analysis": [
            {
                "document": sec["document"],
                "refined_text": sec["text"][:1000],  # limit size for snippet; adjust as needed
                "page_number": sec["page"]
            }
            for sec in ranked_sections
        ]
    }

    output_path = output_dir / "output.json"
    save_json(output_json, output_path)
    print(f"Output written to {output_path}")

if __name__ == "__main__":
    main()
