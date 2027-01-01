"""Uses the built web page in a real browser.

pip install playwright && playwright install chromium
python scripts/get_model.py && python scripts/build_site.py && pytest tests/test_page.py
BROWSER_CHANNEL=msedge takes an installed browser instead of the downloaded one.

Most tests ask for reduced motion, so that nothing has to be waited for. The rising sheets have their own tests.
"""

import functools
import http.server
import io
import itertools
import json
import os
import threading
from pathlib import Path

import pytest
from conftest import TRAVEL, WELLS, make_pdf
from PIL import Image

playwright_api = pytest.importorskip("playwright.sync_api")
SITE = Path(__file__).parent.parent / "_site"
pytestmark = pytest.mark.skipif(not SITE.exists(), reason="needs python scripts/build_site.py")
WAIT = 180_000  # Python and the model take a minute to start on a computer that is busy with other things
LANDED = "#sections li:last-child:not(.waiting)"
# Graphics without a graphics card, the same on every computer. They are slow, and the watchdog would end them.
SOFTWARE_GRAPHICS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"]
# With them the page rests. The tests of the motion pretend that there is a card. They look at the list and not at the
# picture, so nothing is drawn: the processor could not keep up. The other tests draw everything.
PRETEND_A_CARD = """
    const real = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key) { return key === 0x9246 ? "A graphics card" : real.call(this, key); };
    for (const name of ["readPixels", "drawElements", "drawArrays", "drawElementsInstanced"]) WebGL2RenderingContext.prototype[name] = () => {};
"""
WITHOUT_WEBGL = """
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return kind.startsWith("webgl") ? null : real.call(this, kind, ...rest); };
"""
# The page writes down how many entries of the list still wait for their sheet. A look from outside could come too late.
COUNT_THE_WAITING = """
    window.waiting = [];
    new MutationObserver(() => {
        const count = document.querySelectorAll("#sections .waiting").length;
        if (window.waiting.at(-1) !== count) window.waiting.push(count);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
"""
FROM_THE_BROWSER = ("GPU stall due to ReadPixels", "glBlitFramebuffer: Blit feedback loop")  # about its own copies, the page draws straight to the canvas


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
        browser = playwright.chromium.launch(channel=os.environ.get("BROWSER_CHANNEL"), args=SOFTWARE_GRAPHICS)
        yield browser
        browser.close()


def take_away(times):
    """Answers as a download manager does that takes a file away from the page."""
    answers = itertools.count()
    return lambda route: route.fulfill(status=204) if next(answers) < times else route.continue_()


@pytest.fixture
def open_page(browser, address):
    """Opens the page. The test fails if the browser reports an error or asks another server for something."""
    contexts, problems = [], []

    def note(message):
        if message.type in ("error", "warning") and not any(text in message.text for text in FROM_THE_BROWSER):
            problems.append(message.text)

    def start(*, size=(1280, 800), motion=False, card=True, script=None, taken=0):
        context = browser.new_context(
            viewport={"width": size[0], "height": size[1]},
            reduced_motion="no-preference" if motion else "reduce",
            permissions=["clipboard-read", "clipboard-write"],
        )
        contexts.append(context)
        page = context.new_page()
        page.set_default_timeout(WAIT)
        page.asked_for = []
        page.on("console", note)
        page.on("pageerror", lambda error: problems.append(str(error)))
        page.on("request", lambda request: page.asked_for.append(request.url))
        page.on("request", lambda request: None if request.url.startswith((address, "blob:")) else problems.append(request.url))
        for code in ([PRETEND_A_CARD] if motion and card else []) + ([script] if script else []):
            page.add_init_script(code)
        if taken:
            page.route("**/guides/vectors.i8", take_away(taken))
        page.goto(address)
        return page

    yield start
    for context in contexts:
        context.close()
    assert problems == []


@pytest.fixture
def page(open_page):
    page = open_page()
    page.wait_for_selector(LANDED)
    return page


def choose(page, files):
    page.set_input_files("#files", [{"name": name, "mimeType": "application/pdf", "buffer": content} for name, content in files.items()])


def wait_for_ranking(page, task):
    page.wait_for_selector(f'#result:not([hidden]) #asked:text-is("{task}")')
    page.wait_for_selector(LANDED)


def rank(page, persona, task):
    page.fill("#persona", persona)
    page.fill("#task", task)
    page.click("#rank")
    wait_for_ranking(page, task)


def titles(page):
    return page.locator("#sections mark").all_inner_texts()


def examples():
    return json.loads((SITE / "guides" / "guides.json").read_text(encoding="utf-8"))["examples"]


def yellow_share(page):
    """How much of the card index is marked."""
    page.wait_for_timeout(300)
    picture = Image.open(io.BytesIO(page.screenshot(clip=page.locator("#place").bounding_box()))).convert("RGB")
    colors = picture.getcolors(maxcolors=picture.width * picture.height)
    marked = sum(count for count, (red, green, blue) in colors if red > 150 and green > 0.7 * red and blue < 0.5 * red)
    return marked / (picture.width * picture.height)


def test_examples_show_the_ranking_of_the_command_line_without_the_model(page):
    assert len(examples()) == 36
    for example in examples():
        page.click(f'#examples button[aria-label^="{example["task"]}"]')
        assert page.input_value("#persona") == example["persona"]
        title, place = example["right"]["title"], example["right"]["rank"]
        assert (titles(page)[0] == title) == (place == 1)
        assert page.locator("#note").is_visible() == (place > 1)
        if place <= 5:
            assert titles(page)[place - 1] == title
    assert not [url for url in page.asked_for if url.endswith((".onnx", ".wasm"))]


def test_numbers_in_the_text_are_those_of_the_ranking(page):
    places = [example["right"]["rank"] for example in examples()]
    first, near = sum(place == 1 for place in places), sum(place <= 5 for place in places)
    assert page.inner_text("#proof h2") == f"{first} of {len(places)} in first place"
    assert f"{first} times first, {near} times among the first five" in page.inner_text("#proof")
    assert page.locator("#examples .first").count() == first
    assert page.locator("#examples .near").count() == near - first


def test_best_sheets_fly_into_the_list_one_after_the_other(open_page):
    page = open_page(motion=True, script=COUNT_THE_WAITING)
    page.wait_for_selector(LANDED)
    assert page.evaluate("waiting.join('')").endswith("543210")
    page.click("#next")
    page.wait_for_selector(LANDED)
    assert page.evaluate("waiting.join('')").endswith("543210543210")


def test_next_example_can_come_before_the_sheets_have_landed(open_page):
    page = open_page(motion=True)
    for _ in range(4):
        page.click("#next")
        page.wait_for_timeout(300)
    wait_for_ranking(page, examples()[4]["task"])
    assert page.locator("#sections .waiting").count() == 0


def test_page_rests_if_the_processor_has_to_draw(open_page):
    page = open_page(motion=True, card=False)
    page.wait_for_selector("#sections li", state="attached")
    assert page.locator("#sections .waiting").count() == 0
    assert yellow_share(page) > 0.004


def test_pointer_tells_which_section_a_sheet_is(page):
    box, told = page.locator("#place").bounding_box(), set()
    for right in range(2, 9):
        for down in range(2, 9):
            page.mouse.move(box["x"] + box["width"] * right / 10, box["y"] + box["height"] * down / 10)
            told.add(page.inner_text("#pointed"))
    assert sum("of 336, similarity 0." in text for text in told) >= 8


def test_works_without_webgl(open_page):
    page = open_page(script=WITHOUT_WEBGL)
    page.wait_for_selector(LANDED)
    assert yellow_share(page) > 0.004
    choose(page, {"wells.pdf": make_pdf("Village Wells", WELLS)})
    rank(page, "Mechanic", "Repair a pump")
    assert yellow_share(page) > 0.004
    title, at = put_pointer_on_a_sheet(page)
    page.mouse.click(*at)
    assert page.inner_text("#sheet-title") == title
    page.keyboard.press("Escape")
    assert page.locator("#sheet").is_hidden()


def test_question_typed_by_hand_gives_the_ranking_of_the_example(page):
    expected = titles(page)
    page.fill("#task", "")
    persona, task = examples()[0]["persona"], examples()[0]["task"]

    page.evaluate("document.getElementById('asked').textContent = ''")
    page.fill("#persona", persona)
    page.fill("#task", task)
    page.keyboard.press("Enter")
    wait_for_ranking(page, task)

    assert titles(page)[:3] == expected[:3]
    # The 8-bit model gives slightly other numbers in WebAssembly, which can change the last places.
    assert len(set(titles(page)) & set(expected)) >= 4


def test_empty_fields_are_named_under_them_until_they_are_filled(page):
    page.fill("#persona", "")
    page.fill("#task", "  ")
    page.click("#rank")
    assert page.inner_text("#persona-problem") == "Write who you are, a few words are enough."
    assert page.inner_text("#task-problem") == "Write what you want to do."
    assert page.get_attribute("#persona", "aria-invalid") == page.get_attribute("#task", "aria-invalid") == "true"
    assert page.evaluate("document.activeElement.id") == "persona"
    assert page.is_hidden("#working")

    page.keyboard.type("Nurse")
    assert page.is_hidden("#persona-problem")
    assert page.get_attribute("#persona", "aria-invalid") is None
    page.keyboard.press("Enter")
    assert page.evaluate("document.activeElement.id") == "task"
    assert page.is_visible("#task-problem")

    page.click("#next")
    assert page.is_hidden("#task-problem")


def test_own_pdfs_are_ranked_and_copied(page):
    choose(page, {"wells.pdf": make_pdf("Village Wells", WELLS), "travel.pdf": make_pdf("The Coast by Train", TRAVEL)})
    assert page.inner_text("#where") == "Will search 2 PDFs of yours: wells.pdf, travel.pdf"
    rank(page, "Health inspector", "Find out whether the drinking water makes people ill")

    page.click("#copy")
    page.wait_for_selector("text=Copied")
    copied = json.loads(page.evaluate("navigator.clipboard.readText()"))
    assert copied["metadata"]["input_documents"] == ["wells.pdf", "travel.pdf"]
    first = {"document": "wells.pdf", "section_title": "Water Quality", "importance_rank": 1, "page_number": 1}
    assert copied["extracted_sections"][0] == first
    assert "bacteria and arsenic" in copied["subsection_analysis"][0]["refined_text"]

    page.click("text=Back to the six guides")
    wait_for_ranking(page, examples()[0]["task"])
    assert "336 sections" in page.inner_text("#facts")


def test_first_pdf_waits_for_the_reader_and_says_so(page):
    held = []
    page.route("**/engine/python_stdlib.pack", held.append)
    choose(page, {"wells.pdf": make_pdf("Village Wells", WELLS)})
    page.fill("#task", "Repair a pump")
    page.click("#rank")
    page.wait_for_selector("text=Loading the PDF reader, about 10 MB")
    page.wait_for_selector("#working-bar[value]")
    while not held:
        page.wait_for_timeout(50)
    page.unroute("**/engine/python_stdlib.pack")  # lets it go on
    page.wait_for_selector("text=Starting the PDF reader")
    wait_for_ranking(page, "Repair a pump")


def test_pdfs_can_be_dropped_anywhere(page):
    files = page.evaluate_handle("""bytes => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], "wells.pdf", { type: "application/pdf" }));
        return data;
    }""", list(make_pdf("Village Wells", WELLS)))
    page.dispatch_event("footer", "dragenter", {"dataTransfer": files})
    assert page.locator("body[data-over]").count() == 1
    page.dispatch_event("footer", "drop", {"dataTransfer": files})
    assert page.locator("body[data-over]").count() == 0
    assert page.inner_text("#where") == "Will search 1 PDF of yours: wells.pdf"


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
    page.click("text=Back to the six guides")
    assert page.locator("#problem").is_hidden()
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
    page.wait_for_selector(LANDED)
    assert titles(page) == before
    held[0].continue_()
    rank(page, "Developer", "Remove old images")


def test_no_file_has_an_ending_that_download_managers_take():
    assert not [path.name for path in SITE.rglob("*") if path.suffix in (".bin", ".pdf", ".zip")]


def test_vectors_are_asked_for_again_if_they_were_taken_away(open_page):
    page = open_page(taken=1)
    page.wait_for_selector(LANDED)
    assert titles(page)[0] == examples()[0]["right"]["title"]


def test_nothing_is_ranked_without_the_vectors(open_page):
    page = open_page(taken=99)
    page.wait_for_selector("text=The guides could not be loaded (guides/vectors.i8 is incomplete")
    for button in ("#rank", "#next"):
        page.click(button)
    choose(page, {"wells.pdf": make_pdf("Village Wells", WELLS)})
    assert titles(page) == []
    assert page.locator("#result").is_hidden()


def test_model_that_was_taken_away_leaves_the_last_ranking_and_says_why(page):
    before = titles(page)
    page.route("**/*.onnx", take_away(2))
    page.click("#rank")
    page.wait_for_selector("text=The sections could not be ranked. engine/model_quint8_avx2.onnx is incomplete")
    assert titles(page) == before
    rank(page, "Developer", "Remove old images")


def test_cards_open_one_at_a_time(page):
    cards, passages = page.locator("#sections h3 button"), page.locator("#sections .passage")
    assert [passages.nth(i).is_visible() for i in range(5)] == [True, False, False, False, False]
    cards.nth(2).click()
    assert [passages.nth(i).is_visible() for i in range(5)] == [False, False, True, False, False]
    assert cards.nth(2).get_attribute("aria-expanded") == "true"
    cards.nth(2).click()
    assert passages.nth(2).is_hidden()


def put_pointer_on_a_sheet(page):
    """Returns the title of the sheet under the pointer and the place on the screen."""
    box = page.locator("#place").bounding_box()
    for down, right in itertools.product(range(4, 10), range(48, 60, 2)):
        at = box["x"] + box["width"] * right / 100, box["y"] + box["height"] * down / 10
        page.mouse.move(*at)
        if page.locator("#view[data-on-sheet]").count():
            return page.inner_text("#pointed strong"), at
    raise AssertionError("no sheet found")


@pytest.mark.parametrize("motion", [False, True])
def test_click_takes_a_sheet_out_and_escape_puts_it_back(open_page, motion):
    page = open_page(motion=motion)
    page.wait_for_selector(LANDED)
    title, at = put_pointer_on_a_sheet(page)
    page.mouse.click(*at)
    page.wait_for_selector("#sheet[open]:not([style])")  # it has arrived
    assert page.inner_text("#sheet-title") == title
    assert "of 336, similarity 0." in page.inner_text("#sheet-facts")
    assert len(page.inner_text("#sheet-text")) > 20
    box = page.locator("#sheet").bounding_box()
    assert abs(box["x"] + box["width"] / 2 - 640) < 1 and box["height"] <= 800
    page.keyboard.press("Escape")
    page.wait_for_selector("#sheet", state="hidden")

    page.mouse.click(*at)
    page.wait_for_selector("#sheet[open]:not([style])")
    page.mouse.click(20, 400)  # beside the sheet
    page.wait_for_selector("#sheet", state="hidden")


def test_sheet_can_go_back_before_it_has_arrived(open_page):
    page = open_page(motion=True)
    page.wait_for_selector(LANDED)
    _, at = put_pointer_on_a_sheet(page)
    for wait in (30, 250, 500):
        page.mouse.click(*at)
        page.wait_for_timeout(wait)
        page.keyboard.press("Escape")
        page.wait_for_selector("#sheet", state="hidden")
    assert not page.get_attribute("#sheet", "style")  # Chromium may leave an empty one


def test_open_sheet_marks_the_passage_of_the_list(page):
    passage = page.locator("#sections .passage").first.text_content()
    page.click("#sections li:first-child >> text=Read all")
    assert page.inner_text("#sheet-title mark") == titles(page)[0]
    closest = page.locator("#sheet .closest")
    if closest.count():
        assert closest.text_content() == f"Closest to your question: {passage}"
    else:
        assert page.locator("#sheet-text p").all_text_contents() == [passage]
    assert page.get_attribute("#sheet-link", "href") == page.get_attribute("#sections .more a", "href")
    page.click("#sheet-close")
    assert page.locator("#sheet").is_hidden()
    assert page.evaluate("document.activeElement.textContent") == "Read all"


def test_keyboard_goes_from_sheet_to_sheet(page):
    page.focus("#files")
    page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.id") == "place"
    first = page.inner_text("#pointed strong")
    assert first == titles(page)[0]
    page.keyboard.press("ArrowUp")
    behind = page.inner_text("#pointed strong")
    page.keyboard.press("ArrowRight")
    assert len({first, behind, page.inner_text("#pointed strong")}) == 3
    page.focus("#files")
    page.keyboard.press("Tab")
    page.keyboard.press("ArrowUp")
    page.keyboard.press("ArrowDown")
    assert page.inner_text("#pointed strong") == first
    page.keyboard.press("Enter")
    assert page.inner_text("#sheet-title") == first
    page.keyboard.press("Escape")
    assert page.locator("#sheet").is_hidden()
    assert page.evaluate("document.activeElement.id") == "place"


def test_no_sheet_cuts_through_the_one_in_front(page):
    """However high two neighbours stand, the one behind stays behind over its whole width."""
    nearest = page.evaluate("""async () => {
        const { CardIndex } = await import("./card-index.js");
        const canvas = document.createElement("canvas");
        const index = new CardIndex(canvas, canvas.getContext("webgl2"), document.getElementById("place"), true);
        const { documents } = await (await fetch("guides/guides.json")).json();
        index.fill(documents.map(({ name, title, sections }) => ({ name, title, sections: sections.map((one) => ({ title: one.title, text: "" })) })));
        const depth = (number, now, x, y) => {
            const { elements: m } = index.matrixOf({ ...index.sheets[number], now }, index.mesh.matrix.clone());
            return m[14] - (m[8] * x + m[9] * (y - m[13])) / m[10];
        };
        const apart = [];
        for (let number = 1; number < index.sheets.length; number++) {
            if (index.sheets[number].drawer !== index.sheets[number - 1].drawer) continue;
            for (const [front, behind] of [[0, 1], [1, 0]]) for (const x of [-0.5, 0.5]) for (const y of [0, 1.9]) {
                apart.push(depth(number - 1, front, x, y) - depth(number, behind, x, y));
            }
        }
        return Math.min(...apart);
    }""")
    assert nearest > 0.003


@pytest.mark.parametrize("size", [(1024, 700), (1180, 760), (1280, 720), (1440, 900), (1920, 1080)])
def test_parts_of_the_first_screen_do_not_touch(open_page, size):
    page = open_page(size=size)
    page.wait_for_selector(LANDED)
    headline, question, place = (page.locator(name).bounding_box() for name in ("h1", ".lead", "#place"))
    assert headline["y"] + headline["height"] < question["y"]
    ends = page.eval_on_selector_all("h1 span", "spans => spans.map(span => { const text = document.createRange(); text.selectNodeContents(span); return text.getBoundingClientRect().right; })")
    assert max(ends) < place["x"] + 1
    first, second, own = (page.locator(name).bounding_box() for name in ("#rank", "#next", "label[for=files]"))
    assert first["y"] == second["y"]
    assert len({(round(box["width"]), box["height"]) for box in (first, second, own)}) == 1
    weights = page.eval_on_selector_all("#rank, #next, label[for=files]", "all => all.map(one => getComputedStyle(one).fontWeight)")
    assert len(weights) == 3 and len(set(weights)) == 1
    assert page.evaluate("document.documentElement.scrollWidth") == size[0]


@pytest.mark.parametrize("size", [(360, 740), (1024, 700), (1280, 720)])
def test_progress_is_seen_without_scrolling(open_page, size):
    page = open_page(size=size)
    page.wait_for_selector(LANDED)
    page.route("**/*.onnx", lambda route: None)
    page.fill("#task", "Repair a pump")
    page.click("#rank")
    page.wait_for_selector("text=Loading the language model")
    end = page.locator("#cancel").bounding_box()
    assert end["y"] + end["height"] < size[1]


@pytest.mark.parametrize("state", ["example", "miss", "own files", "open sheet"])
def test_phone_shows_everything_without_scrolling_sideways(open_page, state):
    page = open_page(size=(360, 740))
    page.wait_for_selector(LANDED)
    if state == "miss":
        page.locator("#examples button").last.click()
    if state == "own files":
        choose(page, {"a-very-long-name-without-any-space-of-a-report-about-village-wells-2026.pdf": make_pdf("Village Wells", WELLS)})
        rank(page, "Mechanic", "Repair a pump")
    if state == "open sheet":
        page.click("text=Read all")
        box = page.locator("#sheet").bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= 360 and box["y"] >= 0 and box["y"] + box["height"] <= 740
    assert page.evaluate("document.documentElement.scrollWidth") == 360
    low = page.evaluate("""[...document.querySelectorAll('button, label.plain, .bar a, .documents a, .more a, .proof a, .sheet a, input[type=text]')]
        .filter(e => e.offsetHeight && (e.offsetHeight < 44 || e.offsetWidth < 44)).map(e => e.textContent)""")
    assert low == []
    smallest = page.evaluate("Math.min(...[...document.querySelectorAll('body *')].map(e => parseFloat(getComputedStyle(e).fontSize)))")
    assert smallest >= 14
