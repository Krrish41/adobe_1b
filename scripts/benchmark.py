"""Measures time and highest memory of the container on public documents of NIST.

docker build -t section-ranking .
python scripts/benchmark.py [--image section-ranking] [--runs 5] [--memory 200m] [--cpus 4]

Each run is a container of its own, without network. The time includes starting it and loading the model.
The memory is the highest resident size of the process (VmHWM), shared libraries included.
"""

import argparse
import json
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import date
from pathlib import Path

import pypdfium2 as pdfium

from documents import QUESTIONS, download

RUN = r"""
import re, sys
from section_ranking.cli import main
code = main()
print(re.search(r"VmHWM:\s+(\d+)", open("/proc/self/status").read())[1])
sys.exit(code)
"""
COLLECTIONS = {"one document": ["zero-trust"], "six documents": ["csf", "zero-trust", "incidents", "containers", "ai", "identity"]}
QUESTION = {
    "persona": {"role": "IT architect"},
    "job_to_be_done": {"task": "Give contractors and visitors internet access without letting them into internal systems"},
}


def run_once(options, folder):
    command = [
        "docker", "run", "--rm", "--network", "none", "--cpus", str(options.cpus),
        "--memory", options.memory, "--memory-swap", options.memory,
        "-v", f"{folder}:/app/input:ro", "--entrypoint", "python",
        options.image, "-c", RUN, "/app/input", "/app/output",
    ]
    start = time.perf_counter()
    result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8")
    seconds = time.perf_counter() - start
    if result.returncode:
        sys.exit(f"benchmark.py: exit code {result.returncode} (137 means out of memory)\n{result.stderr}")
    return seconds, int(result.stdout.split()[-1]) / 1024


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--image", default="section-ranking")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--memory", default="200m")
    parser.add_argument("--cpus", type=int, default=4)
    options = parser.parse_args()

    documents = json.loads(QUESTIONS.read_text(encoding="utf-8"))["documents"]
    print(f"{date.today()}, {platform.processor()}, {options.cpus} CPUs, {options.memory}, {options.runs} runs each")
    print(f"{'collection':16}{'pages':>6}{'median s':>10}{'min-max s':>13}{'memory MB':>11}")
    for name, keys in COLLECTIONS.items():
        with tempfile.TemporaryDirectory() as folder:
            pages = 0
            for key in keys:
                path = download(*documents[key])
                shutil.copy(path, Path(folder) / f"{key}.pdf")
                pages += len(pdfium.PdfDocument(path))
            (Path(folder) / "challenge1b_input.json").write_text(json.dumps(QUESTION), encoding="utf-8")
            runs = [run_once(options, folder) for _ in range(options.runs)]
        seconds = [run[0] for run in runs]
        spread = f"{min(seconds):.2f}-{max(seconds):.2f}"
        print(f"{name:16}{pages:6}{statistics.median(seconds):10.2f}{spread:>13}{max(run[1] for run in runs):11.0f}", flush=True)


if __name__ == "__main__":
    main()