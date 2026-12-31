"""section-ranking INPUT OUTPUT [--top 5]"""

import argparse
import json
import sys
from pathlib import Path

from .collection import InputError, find_input, rank_collection
from .encoder import Encoder


def main(arguments=None):
    parser = argparse.ArgumentParser(
        prog="section-ranking",
        description="Finds the sections in a folder of PDFs that help a person with a task.",
    )
    parser.add_argument("input", type=Path, help="folder with PDFs and challenge1b_input.json, or a folder of such folders")
    parser.add_argument("output", type=Path, help="folder for challenge1b_output.json")
    parser.add_argument("--top", type=int, default=5, help="number of sections (default: 5)")
    options = parser.parse_args(arguments)

    if find_input(options.input):
        jobs = [(options.input, options.output)]
    else:
        folders = sorted(options.input.iterdir()) if options.input.is_dir() else []
        jobs = [(folder, options.output / folder.name) for folder in folders if folder.is_dir() and find_input(folder)]
    if not jobs:
        print(f"section-ranking: no challenge1b_input.json or persona_job.json in {options.input}", file=sys.stderr)
        return 1

    encoder = Encoder()
    failed = False
    for folder, target in jobs:
        try:
            result = rank_collection(folder, encoder, options.top, warn=lambda text: print(text, file=sys.stderr))
        except InputError as error:
            print(f"section-ranking: {error}", file=sys.stderr)
            failed = True
            continue
        target.mkdir(parents=True, exist_ok=True)
        path = target / "challenge1b_output.json"
        path.write_text(json.dumps(result, ensure_ascii=False, indent=4) + "\n", encoding="utf-8")
        print(path)
    return 1 if failed else 0
