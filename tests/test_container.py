"""Runs the built image without network, so the model has to be inside, and with 200 MB of memory.

docker build -t section-ranking . && IMAGE=section-ranking pytest tests/test_container.py
"""

import json
import os
import subprocess

import pytest

IMAGE = os.environ.get("IMAGE")
pytestmark = pytest.mark.skipif(not IMAGE, reason="needs the name of a built image in IMAGE")


def test_ranking_without_network(collection, tmp_path_factory):
    output = tmp_path_factory.mktemp("output")
    output.chmod(0o777)
    limits = ["--network", "none", "--memory", "200m", "--memory-swap", "200m"]
    volumes = ["-v", f"{collection}:/app/input:ro", "-v", f"{output}:/app/output"]

    result = subprocess.run(["docker", "run", "--rm", *limits, *volumes, IMAGE], capture_output=True, text=True, encoding="utf-8")

    assert result.returncode == 0, result.stderr
    ranking = json.loads((output / "challenge1b_output.json").read_text(encoding="utf-8"))
    assert ranking["extracted_sections"][0]["section_title"] == "Water Quality"
