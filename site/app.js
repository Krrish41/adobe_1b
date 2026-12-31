import { CardIndex } from "./card-index.js";
import { FlatIndex } from "./flat-index.js";

const TOP = 5;
const LONG_WAIT = 60_000;
const MODEL = "engine/model_quint8_avx2.onnx";
const LEFT_OUT = {
  unreadable: (name) => `${name} is not a PDF, or it is damaged.`,
  password: (name) => `${name} is encrypted. Save a copy without a password first.`,
  empty: (name) => `${name} has no text, it is probably a scan.`,
};

const element = (id) => document.getElementById(id);
const count = (number, noun) => `${number.toLocaleString("en")} ${noun}${number === 1 ? "" : "s"}`;
const ordinal = (number) => {
  const ending = { one: "st", two: "nd", few: "rd", other: "th" };
  return number + ending[new Intl.PluralRules("en", { type: "ordinal" }).select(number)];
};

const still = matchMedia("(prefers-reduced-motion: reduce)");
const wide = matchMedia("(min-width: 1180px)");

let index; // the card index on the first screen
let filled = null; // the library whose sections stand in it
let order = []; // all sections with their similarity, the best one first
let guides; // the NIST guides that scripts/build_site.py has read and encoded
let examples = []; // the questions of the test, already encoded
let example = 0;
let own = null; // the visitor's PDFs: files, and their library once they are read
let running = null; // AbortController of the question that is being answered
let shown = null; // the result as JSON
let loadingModel = null;
let showModelProgress = () => {};
let encoders = []; // each encodes one text at a time
let reader = null;

/** A library holds documents, their passages, and one vector per passage in one long array. */
function makeLibrary(documents, vectors) {
  const sections = documents.flatMap((document) => document.sections.map((section) => ({ ...section, document })));
  const first = new Map();
  let total = 0;
  for (const document of documents) {
    first.set(document, total);
    total += document.sections.length;
  }
  const passages = documents.flatMap((document) =>
    document.passages.map(({ section, text }) => ({ section: sections[first.get(document) + section], text })));
  return { documents, sections, passages, vectors };
}

/** The same rule as best_first() in ranking.py: a section counts as much as its best passage. */
function rank(question, { passages, vectors }) {
  const best = new Map();
  const length = Math.hypot(...question);
  passages.forEach((passage, number) => {
    const start = number * question.length;
    let score = 0;
    let own = 0;
    for (let i = 0; i < question.length; i++) {
      score += question[i] * vectors[start + i];
      own += vectors[start + i] ** 2;
    }
    if (!(best.get(passage.section)?.score >= score)) best.set(passage.section, { passage, score, similarity: score / length / Math.sqrt(own) });
  });
  return [...best.values()].sort((a, b) => b.score - a.score);
}

function ask(worker, message, progress) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.progress) progress?.(...data.progress);
      else if (data.failed) reject(new Error(data.failed));
      else resolve(data.answer);
    };
    worker.onerror = (event) => reject(new Error(event.message || "the browser stopped it"));
    worker.postMessage(message);
  });
}

async function get(address, options) {
  const response = await fetch(address, options);
  if (!response.ok) throw new Error(`${address}: ${response.status}`);
  return response;
}

/** Download managers take files away from a page. The answer then counts as good, but it is empty. */
async function getWhole(address, size, progress) {
  for (const cache of ["default", "no-store"]) {
    const { body } = await get(address, { cache });
    const parts = body?.getReader();
    const bytes = new Uint8Array(size);
    let arrived = 0;
    for (let part = await parts?.read(); part && !part.done; part = await parts.read()) {
      if (arrived + part.value.length <= size) bytes.set(part.value, arrived);
      arrived += part.value.length;
      progress?.(arrived, size);
    }
    if (arrived === size) return bytes;
  }
  throw new Error(`${address} is incomplete, a download manager may have taken it`);
}

async function fetchModel() {
  const tokenizerJson = await (await get("engine/tokenizer.json")).json();
  return { tokenizerJson, model: await getWhole(MODEL, guides.modelSize, (...state) => showModelProgress(...state)) };
}

async function startEncoders(wanted, progress, signal) {
  if (!encoders.length) progress("Loading the language model");
  showModelProgress = (done, all) => progress("Loading the language model", done, all, "MB");
  loadingModel ??= fetchModel();
  const files = await loadingModel.catch((problem) => {
    loadingModel = null;
    throw problem;
  });
  signal.throwIfAborted();
  const added = Array.from({ length: Math.max(0, wanted - encoders.length) }, () => new Worker("encoder-worker.js", { type: "module" }));
  if (added.length) progress("Starting the language model");
  encoders.push(...added);
  await Promise.all(added.map((worker) => ask(worker, { type: "start", ...files })));
}

async function encode(texts, progress) {
  const vectors = [];
  let next = 0;
  let done = 0;
  await Promise.all(encoders.map(async (worker) => {
    while (next < texts.length) {
      const index = next++;
      vectors[index] = await ask(worker, { type: "encode", text: texts[index] });
      progress?.(++done, texts.length);
    }
  }));
  return vectors;
}

/** Ends the running question. A worker can't be interrupted, so it is thrown away. */
function cancel() {
  if (!running) return;
  running.abort();
  running = null;
  for (const worker of [...encoders, reader?.worker]) worker?.terminate();
  encoders = [];
  reader = null;
}

/** Loads the PDF reader. It starts as soon as somebody comes near the button, so that the first file waits less. */
function startReader() {
  if (reader) return;
  const worker = new Worker("reader-worker.js", { type: "module" });
  let state = ["Loading the PDF reader, about 10 MB"];
  reader = { worker, tell: null };
  const mine = reader;
  const show = (size) => {
    state = size === "start" ? ["Starting the PDF reader"] : ["Loading the PDF reader, about 10 MB", size, guides.readerSize];
    mine.tell?.(...state);
  };
  mine.watch = (progress) => {
    mine.tell = progress;
    progress(...state);
  };
  mine.ready = ask(worker, { type: "start" }, show);
  mine.ready.catch(() => { if (reader === mine) reader = null; });
}

async function readOwnFiles(files, progress) {
  startReader();
  const { ready, watch, worker } = reader;
  watch(progress);
  await ready;
  const documents = [];
  const leftOut = [];
  for (const file of files) {
    progress(`Reading ${file.name}`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const answer = await ask(worker, { type: "read", name: file.name, bytes }, (done, all) => progress(`Reading ${file.name}, page ${done} of ${all}`, done, all));
    const problem = answer.problem ?? (answer.passages.length ? null : "empty");
    if (problem) leftOut.push(LEFT_OUT[problem](file.name));
    else documents.push({ ...answer, name: file.name, url: URL.createObjectURL(file) });
  }
  return { documents, leftOut };
}

async function readLibrary(files, progress, signal) {
  const { documents, leftOut } = await readOwnFiles(files, progress);
  if (!documents.length) throw new Error(leftOut.join(" "));
  const texts = documents.flatMap((document) => document.forModel);
  const coarse = matchMedia("(pointer: coarse)").matches; // phones have less memory
  const wanted = Math.min(coarse ? 2 : 4, Math.max(1, navigator.hardwareConcurrency - 1), texts.length);
  await startEncoders(wanted, progress, signal);
  const vectors = await encode(texts, (done, all) => progress("Comparing passages", done, all));
  const together = new Float32Array(vectors.length * vectors[0].length);
  vectors.forEach((vector, index) => together.set(vector, index * vector.length));
  return { ...makeLibrary(documents, together), leftOut };
}

async function answerQuestion(persona, task) {
  cancel();
  running = new AbortController();
  const { signal } = running;
  const chosen = own;
  const progress = (...state) => {
    if (!signal.aborted) showWorking(...state);
  };
  showProblem("");
  index.search();
  element("slow").hidden = true;
  setTimeout(() => { if (running && !signal.aborted) element("slow").hidden = false; }, LONG_WAIT);
  try {
    if (chosen) chosen.library ??= await readLibrary(chosen.files, progress, signal);
    await startEncoders(1, progress, signal);
    const [question] = await encode([`${persona}. ${task}`]);
    signal.throwIfAborted();
    const library = chosen?.library ?? guides;
    showResult({ persona, task }, library, rank(question, library));
    running = null;
  } catch (problem) {
    if (signal.aborted) return;
    cancel();
    showProblem(`The sections could not be ranked. ${problem.message}`);
    backToLast();
  }
}

function showProblem(text) {
  element("problem").textContent = text;
  element("problem").hidden = !text;
  if (text) element("problem").scrollIntoView({ block: "nearest" });
}

function showWorking(text, done, all, unit) {
  element("working").hidden = !text;
  element("result").hidden = Boolean(text) || !shown;
  if (!text) return;
  const amount = (number) => Math.round(number / 1e6);
  element("working-text").textContent = unit === "MB" && all ? `${text}, ${amount(done)} of ${amount(all)} MB` : text;
  const bar = element("working-bar");
  if (all) {
    bar.max = all;
    bar.value = done;
  } else {
    bar.removeAttribute("value");
  }
}

/** Show the last ranking again, for example after a question that was cancelled. */
function backToLast() {
  showWorking(null);
  if (shown) riseAgain();
}

function make(tag, text, className) {
  const made = document.createElement(tag);
  if (text) made.textContent = text;
  if (className) made.className = className;
  return made;
}

function linkTo(document, page) {
  const link = make("a", `${document.name}, page ${page}`);
  link.href = `${document.url}#page=${page}`;
  link.target = "_blank";
  link.rel = "noopener";
  return link;
}

function showResult(question, library, ranking, notes = library.leftOut ?? []) {
  order = ranking;
  const best = ranking.slice(0, TOP).map(({ passage }) => passage);
  shown = asJson(question, library, best);
  element("facts").textContent = `Best of ${count(library.sections.length, "section")}`;
  element("asked").textContent = question.task;
  element("note").textContent = notes.join(" ");
  element("note").hidden = !notes.length;
  element("copy").textContent = "Copy JSON";
  element("sections").replaceChildren(...best.map(({ section, text }, place) => {
    const item = make("li", "", "waiting");
    const title = make("h3");
    const button = make("button");
    const more = make("div", "", "more");
    button.type = "button";
    button.append(make("span", place + 1), make("span"));
    button.lastChild.append(make("mark", section.title));
    button.addEventListener("click", () => openCard(button.getAttribute("aria-expanded") === "true" ? null : item));
    title.append(button);
    const whole = make("button", "Read all", "whole");
    const row = make("div", "", "row");
    whole.type = "button";
    whole.addEventListener("click", () => {
      const short = more.firstChild.classList.toggle("short");
      whole.textContent = short ? "Read all" : "Less";
      whole.setAttribute("aria-expanded", String(!short));
    });
    row.append(linkTo(section.document, section.page), whole);
    more.append(make("p", text, "passage short"), row);
    item.append(title, more);
    return item;
  }));
  showWorking(null);
  openCard(element("sections").firstChild);
  element("sections").scrollTop = 0;
  point(null);
  if (filled !== library) {
    filled = library;
    index.fill(library.documents.map(({ name, title, sections }) => ({
      name, title: title ?? name.replace(/\.pdf$/i, ""), sections: sections.map((section) => ({ title: section.title, text: "" })),
    })).map((document, number) => {
      const texts = library.documents[number].passages;
      const first = new Map();
      for (const { section, text } of texts) if (!first.has(section)) first.set(section, text);
      document.sections.forEach((section, place) => { section.text = first.get(place) ?? ""; });
      return document;
    }));
  }
  riseAgain();
}

/** Let the sheets of the card index rise, and the best ones fly into the list. */
function riseAgain() {
  const { sections } = filled;
  const numbers = new Map(sections.map((section, number) => [section, number]));
  const scores = new Array(sections.length).fill(0);
  for (const { passage, similarity } of order) scores[numbers.get(passage.section)] = similarity;
  const items = [...element("sections").children];
  for (const item of items) item.classList.add("waiting");
  index.ask(scores, order.slice(0, TOP).map(({ passage }) => numbers.get(passage.section)), {
    landing: (place) => items[place].getBoundingClientRect(),
    landed: (place) => items[place].classList.remove("waiting"),
  });
}

/** Show the passage of one card, and close the others. */
function openCard(item) {
  for (const card of element("sections").children) {
    card.querySelector("button").setAttribute("aria-expanded", String(card === item));
    card.querySelector(".more").hidden = card !== item;
  }
  const passage = item?.querySelector(".short");
  if (passage) item.querySelector(".whole").hidden = passage.scrollHeight <= passage.clientHeight + 1;
}

/** Say which section stands at a place in the card index. */
function point(number) {
  index.touch(number);
  if (number === null || !filled) {
    element("pointed").textContent = "Each sheet is a section. The closer it comes to the question, the higher it stands.";
    return;
  }
  const section = filled.sections[number];
  const place = order.findIndex(({ passage }) => passage.section === section);
  const title = make("strong", section.title);
  const similarity = place < 0 ? "" : `, similarity ${order[place].similarity.toFixed(2)}`;
  element("pointed").replaceChildren(title, `${place < 0 ? "Without text" : `${ordinal(place + 1)} of ${filled.sections.length}`}${similarity}. ${section.document.name}, page ${section.page}`);
}

/** The same form as collection.py writes. */
function asJson({ persona, task }, { documents }, passages) {
  return {
    metadata: {
      input_documents: documents.map(({ name }) => name),
      persona,
      job_to_be_done: task,
      processing_timestamp: new Date().toISOString(),
    },
    extracted_sections: passages.map(({ section }, index) => ({
      document: section.document.name,
      section_title: section.title,
      importance_rank: index + 1,
      page_number: section.page,
    })),
    subsection_analysis: passages.map(({ section, text }) => ({
      document: section.document.name,
      refined_text: text,
      page_number: section.page,
    })),
  };
}

function showWhere() {
  element("where").textContent = own
    ? `${own.library ? "Searches" : "Will search"} ${count(own.files.length, "PDF")} of yours: ${own.files.map((file) => file.name).join(", ")}`
    : "Searches six NIST security guides.";
  element("guides").hidden = !own;
  element("next").hidden = Boolean(own);
}

function chooseFiles(files) {
  if (!files.length || !index) return;
  for (const document of own?.library?.documents ?? []) URL.revokeObjectURL(document.url);
  own = { files: [...files] };
  element("files").value = "";
  showProblem("");
  showWhere();
  startReader();
  element("task").focus({ preventScroll: true });
  element("task").select();
}

function chooseGuides() {
  own = null;
  showProblem("");
  showWhere();
}

function showExample(number) {
  cancel();
  chooseGuides();
  example = number;
  const { persona, task, right, vector } = examples[number];
  element("persona").value = persona;
  element("task").value = task;
  const notes = right.rank === 1 ? [] : [`The right section, "${right.title}", comes ${ordinal(right.rank)}.`];
  showResult({ persona, task }, guides, rank(vector, guides), notes);
}

function goToIndex() {
  scrollTo({ top: 0, behavior: still.matches ? "auto" : "smooth" });
}

function listExamples() {
  const tell = ({ persona, task, right }) => {
    element("tried").replaceChildren(make("strong", task), `${persona}. The right section, "${right.title}", came ${ordinal(right.rank)}.`);
  };
  const sorted = examples.map((one, number) => ({ ...one, number })).sort((a, b) => a.right.rank - b.right.rank);
  element("examples").replaceChildren(...sorted.map((one) => {
    const item = make("li");
    const { rank: place } = one.right;
    const button = make("button", place, place === 1 ? "first" : place <= TOP ? "near" : "far");
    button.type = "button";
    button.setAttribute("aria-label", `${one.task}: right section in ${ordinal(place)} place`);
    button.addEventListener("pointerenter", () => tell(one));
    button.addEventListener("focus", () => tell(one));
    button.addEventListener("click", () => {
      goToIndex();
      showExample(one.number);
    });
    item.append(button);
    return item;
  }));
  element("tried").textContent = wide.matches ? "Point at a sheet to read its question." : "Touch a sheet to run its question.";
}

async function copy() {
  try {
    await navigator.clipboard.writeText(JSON.stringify(shown, null, 2));
    element("copy").textContent = "Copied";
  } catch {
    element("copy").textContent = "Copying is blocked";
  }
  setTimeout(() => { element("copy").textContent = "Copy JSON"; }, 2000);
}

function makeIndex() {
  const canvas = element("index");
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "high-performance" });
  return context ? new CardIndex(canvas, context, element("place"), still.matches) : new FlatIndex(canvas, element("place"));
}

/** Resolves when the browser has shown what is on the page, or after a moment if the page is covered. */
function shownOnce() {
  return Promise.race([
    new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve)); }),
    new Promise((resolve) => { setTimeout(resolve, 200); }),
  ]);
}

async function start() {
  const [content] = await Promise.all([
    get("guides/guides.json").then((response) => response.json()),
    document.fonts.load('700 25px "Source Sans 3"'), // the sheets are written with it
  ]);
  const { documents, vectorSize: size } = content;
  const rows = documents.reduce((sum, { passages }) => sum + passages.length, content.examples.length);
  const all = new Int8Array((await getWhole("guides/vectors.i8", rows * size)).buffer); // index.html has asked for it already
  guides = { ...makeLibrary(documents, all), modelSize: content.modelSize, readerSize: content.readerSize };
  examples = content.examples.map((one, number) => {
    const at = (guides.passages.length + number) * size;
    return { ...one, vector: all.subarray(at, at + size) };
  });
  element("documents").replaceChildren(...documents.map(({ name, title, url }) => {
    const item = make("li");
    const link = make("a", `${title}, ${name}`);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    item.append(link);
    return item;
  }));
  listExamples();
  element("persona").value = examples[0].persona;
  element("task").value = examples[0].task;
  await shownOnce(); // building the index takes a moment
  index = makeIndex();
  showExample(0);
}

element("question").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!index) return; // the guides are not there yet
  if (!wide.matches) goToIndex();
  answerQuestion(element("persona").value.trim(), element("task").value.trim()).then(showWhere);
});
element("task").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey) return;
  event.preventDefault();
  element("question").requestSubmit();
});
element("question").addEventListener("input", () => { // whoever writes a question will need the model
  loadingModel ??= fetchModel();
  loadingModel.catch(() => { loadingModel = null; });
});
element("next").addEventListener("click", () => {
  if (!index) return;
  if (!wide.matches) goToIndex();
  showExample((example + 1) % examples.length);
});
element("files").addEventListener("change", (event) => chooseFiles(event.target.files));
for (const sign of ["pointerenter", "pointerdown", "focusin"]) element("own").addEventListener(sign, () => { if (guides) startReader(); });
element("guides").addEventListener("click", () => showExample(example));
element("copy").addEventListener("click", copy);
element("cancel").addEventListener("click", () => {
  cancel();
  backToLast();
});
element("view").addEventListener("pointermove", (event) => {
  if (!index || !filled) return;
  index.point(event.clientX, event.clientY);
  if (!running) point(event.target.closest(".lead, .answer, a") ? null : index.at(event.clientX, event.clientY));
});
element("view").addEventListener("pointerleave", () => { if (filled && !running) point(null); });

let dragDepth = 0;
const markDrop = (on) => document.body.toggleAttribute("data-over", on);
addEventListener("dragenter", () => {
  if (guides) startReader();
  markDrop(++dragDepth > 0);
});
addEventListener("dragleave", () => markDrop(--dragDepth > 0));
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  markDrop(false);
  chooseFiles(event.dataTransfer.files);
});

start().catch((problem) => showProblem(`The guides could not be loaded (${problem.message}). Check the connection and reload the page.`));
