import pdfplumber
import re

def parse_documents(pdf_path):
    """
    Simplified heuristic to extract sections from PDF:
    - Treat lines starting with numbering (e.g. "1.", "2.1") or uppercase as section titles.
    - Accumulate following lines as section text until next heading or page end.
    Returns list of dicts with: {title, page, text}.
    """
    sections = []
    current_section = None

    with pdfplumber.open(pdf_path) as pdf:
        for page_num, page in enumerate(pdf.pages, 1):
            text = page.extract_text()
            if not text:
                continue

            lines = [line.strip() for line in text.split('\n') if line.strip()]
            for idx, line in enumerate(lines):
                # Heading heuristic:
                # 1) Numbered headings start with digits and dots + space
                # 2) All uppercase lines
                # 3) Capitalized lines (optional)
                if (re.match(r'^(\d+(\.\d+)*)\s', line) or
                   line.isupper() or
                   re.match(r'^[A-Z][a-z]+( [A-Z][a-z]+)*$', line)):
                    # Start new section
                    if current_section:
                        sections.append(current_section)
                    current_section = {
                        "title": line,
                        "page": page_num,
                        "text": ""
                    }
                else:
                    # Append content lines to current section if exists
                    if current_section:
                        if current_section["text"]:
                            current_section["text"] += " " + line
                        else:
                            current_section["text"] = line

        # Append last section
        if current_section:
            sections.append(current_section)

    # Filter out empty text sections
    filtered_sections = [s for s in sections if s["text"].strip()]
    return filtered_sections
