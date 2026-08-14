# Challenge 1b: Multi-Collection PDF Analysis

This project implements an advanced, persona-driven solution for extracting, ranking, and structuring relevant content from multiple collections of PDF documents, as required by [Challenge 1b: Multi-Collection PDF Analysis](https://github.com/jhaaj08/Adobe-India-Hackathon25/tree/main/Challenge_1b). The solution is fully generic — supporting any set of personas, jobs-to-be-done, and document collections.

---

## Approach

- **Multi-Collection & Configurable**: Each collection (e.g., "Travel Guides", "Learning Resources", "Recipes", etc.) has its own set of PDFs and input config. The system processes any number of collections, extracting content relevant to the specific persona and use case described in the collection's input.
- **PDF Content and Structure Extraction**: Uses `pdfplumber` to accurately extract text, paragraph grouping, layout (headings, font sizes, etc.) on a per-page basis to break down documents into logical sections and subsections.
- **Semantic Relevance Ranking**: Employs [sentence-transformers](https://www.sbert.net/) (`all-MiniLM-L6-v2`) to generate embeddings for both persona/task statements and extracted PDF content, ranking each section/subsection by semantic similarity. The most relevant sections are surfaced for the persona's job-to-be-done.
- **Standardized Output**: For each collection, generates an output JSON file (`challenge1b_output.json`) following the official schema, including section metadata, importance ranks, refined text, and all scenario details.
- **Reproducibility & Automation**: Supports both Dockerized and local Python execution; all run commands and folder setups are fully documented in `Commands to run.txt`.

---

## Models and Libraries Used

- **Python 3.9+**
- [`pdfplumber`](https://pypi.org/project/pdfplumber/) — Robust PDF parsing and text extraction
- [`sentence-transformers`](https://www.sbert.net/), via HuggingFace — For semantic similarity, using the `all-MiniLM-L6-v2` model
- **Standard Python libraries:** `os`, `json`, `pathlib`, `re`, etc.

---

## Project Structure

```
input/
persona_job.json          # Example input configuration (for single-collection mode)
*.pdf                     # PDFs for processing
model/
  huggingface/
    hub/
      models--sentence-transformers--all-MiniLM-L6-v2/
output/
  output.json             # Example output for single-collection mode
Commands to run.txt       # Step-wise instructions to build/run
Dockerfile                # For Docker builds/runs
main.py                   # Program entry point
pdf_parser.py             # PDF text/structure logic
relevance_model.py        # Embedding & ranking logic
requirements.txt          # All dependencies
utils.py                  # Helper/util functions
README.md                 # (You are reading this)
```

> For multi-collection runs, replicate the above folder structure per-collection (see Challenge 1b spec).

---

## How to Build and Run

Run instructions are also provided in **Commands to run.txt**.

### With Docker (Recommended)

1. **Prepare your input:** Place collections and config files as per the structure above.

2. **Build the Docker image:**
```bash
docker build --platform linux/amd64 -t challenge1b-multi-pdf:latest .
```

3. **Run the container (adjust paths as needed):**
```bash
docker run --rm \
  -v /absolute/path/to/input:/app/input \
  -v /absolute/path/to/output:/app/output \
  --network none challenge1b-multi-pdf:latest
```

Replace `/absolute/path/to/input` and `/absolute/path/to/output` with the relevant folder paths.

See Commands to run.txt for further variations, including per-collection runs.

### Running Locally (Python)

**Install dependencies:**
```bash
pip install -r requirements.txt
```

**Run the main script (per collection or generically):**
```bash
python main.py --input_dir input --input_json input/persona_job.json --output_json output/output.json
```

**Or for a named collection:**
```bash
python main.py --input_dir "Collection 1/PDFs" --input_json "Collection 1/challenge1b_input.json" --output_json "Collection 1/challenge1b_output.json"
```

---

## Input & Output Format

### Input (persona_job.json or challenge1b_input.json)

```json
{
  "challenge_info": { "challenge_id": "round_1b_XXX", "test_case_name": "..." },
  "documents": [{ "filename": "doc.pdf", "title": "Title" }],
  "persona": { "role": "User Persona" },
  "job_to_be_done": { "task": "Use case description" }
}
```

### Output (output.json or challenge1b_output.json)

```json
{
  "metadata": {
    "input_documents": ["list of pdf names"],
    "persona": "User Persona",
    "job_to_be_done": "Task description"
  },
  "extracted_sections": [
    {
      "document": "source.pdf",
      "section_title": "Title",
      "importance_rank": 1,
      "page_number": 1
    }
  ],
  "subsection_analysis": [
    {
      "document": "source.pdf",
      "refined_text": "Content",
      "page_number": 1
    }
  ]
}
```

---

## Key Features

- **Truly multi-collection**: Add any number of collections or new task/persona documents without code changes
- **Persona-aware**: Extraction and ranking are guided by persona/job context, not just keywords
- **Semantic importance ranking**: Uses modern NLP models for robust content selection
- **Standards-compliant output**: JSON output readily usable for challenge evaluation or further downstream use
- **Easy, reproducible execution**: Docker and CLI run scenarios included, with all paths/configs specified in Commands to run.txt
