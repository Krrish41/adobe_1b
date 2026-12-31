"""Uses the built web page in a real browser.

pip install playwright && playwright install chromium
python scripts/get_model.py && python scripts/build_site.py && pytest tests/test_page.py
BROWSER_CHANNEL=msedge takes an installed browser instead of the downloaded one.
"""

import functools
import http.server
import json
import os
import threading
from pathlib import Path

import pytest
from conftest import TRAVEL, WELLS, make_pdf

playwright_api = pytest.importorskip("playwright.sync_api")
SITE = Path(__file__).parent.parent / "_site"
pytestmark = pytest.mark.skipif(not SITE.exists(), reason="needs python scripts/build_site.py")
WAIT = 60_000


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


@pytest.fixture(scope="module")
def address():
    handler = functools.partial(QuietHandler, directory=SITE)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/"
    server.shutdown()


@pytest.fixture(scope="module")
def browser():
    with playwright_api.sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=os.environ.get("BROWSER_CHANNEL"))
        yield browser
        browser.close()


@pytest.fixture
def page(browser, address):
    """The page with its first example. Fails the test on errors in the browser and on requests to other servers."""
    context = browser.new_context(viewport={"width": 1280, "height": 800}, permissions=["clipboard-read", "clipboard-write"])
    page = context.new_page()
    page.set_default_timeout(WAIT)
    problems, page.asked_for = [], []
    page.on("console", lambda message: problems.append(message.text) if message.type in ("error", "warning") else None)
    page.on("pageerror", lambda error: problems.append(str(error)))
    page.on("request", lambda request: page.asked_for.append(request.url))
    page.goto(address)
    page.wait_for_selector("#sections li")
    yield page
    context.close()
    assert problems == []
    assert [url for url in page.asked_for if not url.startswith((address, "blob:"))] == []


def choose(page, files):
    page.set_input_files("#files", [{"name": name, "mimeType": "application/pdf", "buffer": content} for name, content in files.items()])


def rank(page, persona, task):
    page.fill("#persona", persona)
    page.fill("#task", task)
    page.click("#rank")
    page.wait_for_function("task => !document.getElementById('result').hidden && document.getElementById('asked').textContent === task", arg=task)


def titles(page):
    return page.locator("#sections h3").all_inner_texts()


def examples():
    return json.loads((SITE / "guides" / "guides.json").read_text(encoding="utf-8"))["examples"]


def test_examples_show_the_ranking_of_the_command_line_without_the_model(page):
    for example in examples():
        page.click(f'#examples button:has-text("{example["task"]}")')
        assert page.input_value("#persona") == example["persona"]
        title, place = example["right"]["title"], example["right"]["rank"]
        assert (titles(page)[0] == title) == (place == 1)
        assert page.locator("#note").is_visible() == (place > 1)
    assert not [url for url in page.asked_for if url.endswith((".onnx", ".wasm"))]


def test_question_typed_by_hand_gives_the_ranking_of_the_example(page):
    expected = titles(page)
    page.fill("#task", "")
    persona, task = examples()[0]["persona"], examples()[0]["task"]

    page.evaluate("document.getElementById('asked').textContent = ''")
    rank(page, persona, task)

    assert titles(page)[:3] == expected[:3]
    # The 8-bit model gives slightly other numbers in WebAssembly, which can change the last places.
    assert len(set(titles(page)) & set(expected)) >= 4


def test_own_pdfs_are_ranked_and_copied(page):
    choose(page, {"wells.pdf": make_pdf("Village Wells", WELLS), "travel.pdf": make_pdf("The Coast by Train", TRAVEL)})
    rank(page, "Health inspector", "Find out whether the drinking water makes people ill")

    page.click("#copy")
    page.wait_for_selector("text=Copied")
    copied = json.loads(page.evaluate("navigator.clipboard.readText()"))
    assert copied["metadata"]["input_documents"] == ["wells.pdf", "travel.pdf"]
    first = {"document": "wells.pdf", "section_title": "Water Quality", "importance_rank": 1, "page_number": 1}
    assert copied["extracted_sections"][0] == first
    assert "bacteria and arsenic" in copied["subsection_analysis"][0]["refined_text"]


def test_pdfs_that_cannot_be_read_are_named(page):
    choose(page, {
        "broken.pdf": b"not a PDF at all",
        "locked.pdf": make_pdf("Village Wells", WELLS, password="secret"),
        "scan.pdf": make_pdf("", {}),
        "travel.pdf": make_pdf("The Coast by Train", TRAVEL),
    })
    rank(page, "Family with children", "Find a place to swim")

    assert titles(page)[0] == "Beaches"
    note = page.inner_text("#note")
    assert "broken.pdf is not a PDF" in note and "locked.pdf is encrypted" in note and "scan.pdf has no text" in note


def test_only_broken_files_leave_the_last_ranking_and_say_why(page):
    choose(page, {"broken.pdf": b"not a PDF at all"})
    before = titles(page)
    page.click("#rank")
    page.wait_for_selector("text=The sections could not be ranked. broken.pdf is not a PDF")
    assert titles(page) == before
    page.click("text=Back to the NIST guides")
    rank(page, "Developer", "Remove old images")


def test_loading_the_model_can_be_cancelled(page):
    before, held = titles(page), []
    page.route("**/*.onnx", held.append)
    page.fill("#task", "Remove old images")
    page.click("#rank")
    page.wait_for_selector("text=Loading the language model")
    while not held:
        page.wait_for_timeout(50)
    page.click("#cancel")
    assert titles(page) == before
    held[0].continue_()
    rank(page, "Developer", "Remove old images")


def test_long_passage_opens(page):
    passage = page.locator(".passage").first
    short = passage.bounding_box()["height"]
    page.locator(".more").first.click()
    assert passage.bounding_box()["height"] > short
    page.locator("text=Show less").click()
    assert passage.bounding_box()["height"] == short


@pytest.mark.parametrize("state", ["example", "miss", "own files"])
def test_phone_shows_everything_without_scrolling_sideways(page, state):
    page.set_viewport_size({"width": 360, "height": 740})
    if state == "miss":
        page.locator("#examples button").last.click()
    if state == "own files":
        choose(page, {"a-very-long-name-without-any-space-of-a-report-about-village-wells-2026.pdf": make_pdf("Village Wells", WELLS)})
        rank(page, "Mechanic", "Repair a pump")
    assert page.evaluate("document.documentElement.scrollWidth") == 360
    low = page.evaluate("""[...document.querySelectorAll('button, label.plain, .bar a, .documents a, .source a, input[type=text]')]
        .filter(e => e.offsetHeight && e.offsetHeight < 44).map(e => e.textContent)""")
    assert low == []
    smallest = page.evaluate("Math.min(...[...document.querySelectorAll('body *')].map(e => parseFloat(getComputedStyle(e).fontSize)))")
    assert smallest >= 14
