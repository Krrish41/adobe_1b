# Section ranking

Section ranking is a command line tool that finds the sections in a set of PDFs that help a person with a task. It runs without a network, on the processor alone.

**[Ask a question in the browser](https://krrish41.github.io/adobe_1b/)**. Each section is a sheet in a card index, and the closer it comes to your question, the higher it rises. Click one to read the section. The language model runs on your computer, nothing is uploaded.

![A card index with a sheet for each section of six NIST guides. The sheets that fit the question of a developer stand highest, and the five best are the list on the right](docs/page.jpg)

It is for anyone who has a pile of long PDFs and one question. It began as an entry for round 1B of the Adobe India Hackathon 2025 and was rewritten in December 2026.

## Use it

Put the PDFs and a file `challenge1b_input.json` into `input/`:

```json
{
  "persona": { "role": "Developer" },
  "job_to_be_done": { "task": "Keep passwords and keys out of container images" }
}
```

```bash
docker build -t section-ranking .
docker run --rm --network none -v "$PWD/input:/app/input:ro" -v "$PWD/output:/app/output" section-ranking
```

`output/challenge1b_output.json` then holds the five best sections with document, title and page, and the best passage of each. `--top 10` gives more. A folder of such folders works too.

Without Docker, with Python 3.13 or newer:

```bash
python scripts/get_model.py
pip install .
section-ranking input output
```

## How it ranks

1. [PDF outline](https://github.com/Krrish41/PDF_Processing_Solution) cuts each PDF at its headings.
2. Sections are cut between sentences into passages of up to 120 words. Each passage is read together with the title of its section.
3. The language model all-MiniLM-L6-v2, in its 8-bit version of 23 MB, turns passages and question into vectors. The angle between them says how alike the meaning is.
4. A section ranks as high as its best passage.

The model is downloaded once, in a fixed version with a checksum, and is part of the image.

## How well it works

The test has 36 questions about the six NIST guides in `documents/`, which have 336 sections. The questions were written from the tables of contents before the first ranking, by the author of this repository. Measured on 2027-01-01 on a laptop with an Intel i7-12700H:

| Method | Right section first | In the top 3 | In the top 5 |
| :--- | ---: | ---: | ---: |
| Passages with title, this package | 20 | 26 | 27 |
| Whole sections | 18 | 24 | 26 |
| Search for the same words (BM25) | 12 | 20 | 23 |

The first line is not the same on every processor. The last two rows are from [one test run on GitHub](https://github.com/Krrish41/adobe_1b/actions/runs/53049253158) on 2026-12-31 (UTC):

| Processor | Python | Right section first | In the top 3 | In the top 5 |
| :--- | :--- | ---: | ---: | ---: |
| Intel i7-12700H, the laptop | 3.14 | 20 | 26 | 27 |
| AMD EPYC 7763 | 3.13 | 20 | 26 | 27 |
| AMD EPYC 9V45 | 3.14 | 17 | 26 | 27 |

The likely reason is rounding: the 8-bit model reacts to differences in the last digits, the full model of 90 MB hardly does. Which step of the calculation differs is still open. The full model is not better, it reaches 16, 25 and 27 on the laptop. Each test run on GitHub prints the numbers of its servers.

On the three example collections of the hackathon it does badly: of the five expected sections of each, 1, 1 and 0 are in its top five. `python scripts/evaluate.py --verbose` prints the rank for each question, and `--collections` with the folder of these examples adds them.

## Speed and memory

One document of 59 pages takes 5.4 seconds, six documents with 346 pages take 32 seconds, with at most 199 MB of memory. Each is the median of five runs with the start of the container and the loading of the model. The container had 200 MB, four processors and no network. The computer was a laptop with an Intel i7-12700H on 2026-12-31, and other programs were running on it, so single runs took from 4.8 to 11.2 and from 24 to 41 seconds. `python scripts/benchmark.py` repeats it.

## Tests

```bash
python scripts/get_model.py
pip install ".[dev,page]"
playwright install chromium
python scripts/build_site.py
IMAGE=section-ranking pytest
```

One test starts the container without a network and with 200 MB of memory.

The page shows the guides as `python scripts/encode_guides.py` has read and encoded them, on the same laptop on 2026-12-31 (UTC). The result lies in `site/guides/`, so that the ranking doesn't depend on the server that builds the page. A change of the engine needs a new run, and a test notices if it is missing.

## What it can't do

- It compares meaning and doesn't understand exclusions. Asked for a vegetarian menu, it suggested meatloaf.
- The model was trained on English texts.
- Scans have no text to rank.

## License

[MIT](LICENSE). The guides in `documents/` are publications of NIST and not subject to copyright in the United States. The model is under Apache-2.0. The web page also contains ONNX Runtime Web (MIT), Tokenizers.js (Apache-2.0), Pyodide (MPL-2.0), pypdfium2 with PDFium (BSD-3-Clause, Apache-2.0), three.js (MIT) and the fonts Source Sans 3 and Archivo (OFL-1.1).
