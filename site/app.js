const TOP = 5;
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

let guides; // the NIST guides that scripts/build_site.py has read and encoded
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
  passages.forEach((passage, index) => {
    const start = index * question.length;
    let score = 0;
    for (let i = 0; i < question.length; i++) score += question[i] * vectors[start + i];
    if (!(best.get(passage.section)?.score >= score)) best.set(passage.section, { passage, score });
  });
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, TOP).map(({ passage }) => passage);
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

async function get(address) {
  const response = await fetch(address);
  if (!response.ok) throw new Error(`${address}: ${response.status}`);
  return response;
}

async function fetchModel() {
  const tokenizerJson = await (await get("engine/tokenizer.json")).json();
  const model = new Uint8Array(guides.modelSize);
  const body = (await get(MODEL)).body.getReader();
  let size = 0;
  for (let part = await body.read(); !part.done; part = await body.read()) {
    model.set(part.value, size);
    size += part.value.length;
    showModelProgress(size, model.length);
  }
  return { tokenizerJson, model };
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
  for (const worker of [...encoders, reader]) worker?.terminate();
  encoders = [];
  reader = null;
}

async function readOwnFiles(files, progress) {
  if (!reader) {
    progress("Loading the PDF reader, about 9 MB");
    reader = new Worker("reader-worker.js", { type: "module" });
    await ask(reader, { type: "start" });
  }
  const documents = [];
  const leftOut = [];
  for (const file of files) {
    progress(`Reading ${file.name}`);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const answer = await ask(reader, { type: "read", name: file.name, bytes }, (done, all) => progress(`Reading ${file.name}`, done, all));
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
    showWorking(null);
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
  const amount = (number) => (unit === "MB" ? Math.round(number / 1e6) : number);
  element("working-text").textContent = all ? `${text}, ${amount(done)} of ${amount(all)}${unit ? ` ${unit}` : ""}` : text;
  const bar = element("working-bar");
  if (all) {
    bar.max = all;
    bar.value = done;
  } else {
    bar.removeAttribute("value");
  }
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

function showResult(question, library, passages, notes = library.leftOut ?? []) {
  shown = asJson(question, library, passages);
  element("asked").textContent = question.task;
  element("facts").textContent = `Best of ${count(library.sections.length, "section")} in ${count(library.documents.length, "document")}`;
  element("note").textContent = notes.join(" ");
  element("note").hidden = !notes.length;
  element("copy").textContent = "Copy JSON";
  element("sections").replaceChildren(...passages.map(({ section, text }) => {
    const item = make("li");
    const title = make("h3");
    title.append(make("mark", section.title));
    const source = make("p", "", "source");
    source.append(linkTo(section.document, section.page));
    item.append(title, source, make("p", text, "passage"));
    return item;
  }));
  showWorking(null);
  for (const item of element("sections").children) shorten(item);
}

/** Show four lines of a long passage, and the rest on demand. */
function shorten(item) {
  const passage = item.querySelector(".passage");
  passage.classList.add("short");
  if (passage.scrollHeight <= passage.clientHeight + 1) return;
  const button = make("button", "Show the whole passage", "more");
  button.type = "button";
  button.setAttribute("aria-expanded", "false");
  button.addEventListener("click", () => {
    const short = passage.classList.toggle("short");
    button.textContent = short ? "Show the whole passage" : "Show less";
    button.setAttribute("aria-expanded", String(!short));
  });
  item.append(button);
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

function showDocuments() {
  const entries = own ? own.files.map((file) => make("li", file.name)) : guides.documents.map((document) => {
    const item = make("li");
    const link = make("a", document.name);
    link.href = document.url;
    link.target = "_blank";
    link.rel = "noopener";
    item.append(link, make("span", document.title));
    return item;
  });
  element("documents").replaceChildren(...entries);
  element("guides").hidden = !own;
}

function chooseFiles(files) {
  if (!files.length) return;
  for (const document of own?.library?.documents ?? []) URL.revokeObjectURL(document.url);
  own = { files: [...files] };
  element("files").value = "";
  showProblem("");
  showDocuments();
}

function chooseGuides() {
  own = null;
  showProblem("");
  showDocuments();
}

function showExample(example) {
  cancel();
  chooseGuides();
  element("persona").value = example.persona;
  element("task").value = example.task;
  const { title, rank: place } = example.right;
  const notes = place === 1 ? [] : [`A miss: the right section, "${title}", comes ${ordinal(place)}.`];
  showResult(example, guides, rank(example.vector, guides), notes);
}

function goToAnswer() {
  if (!matchMedia("(min-width: 900px)").matches) element("answer").scrollIntoView();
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

async function start() {
  const [content, vectors] = await Promise.all([
    get("guides/guides.json").then((response) => response.json()),
    get("guides/vectors.bin").then((response) => response.arrayBuffer()),
  ]);
  const all = new Int8Array(vectors);
  const size = content.vectorSize;
  const documents = content.documents;
  guides = { ...makeLibrary(documents, all), modelSize: content.modelSize };
  const examples = content.examples.map((example, index) => {
    const at = (guides.passages.length + index) * size;
    return { ...example, vector: all.subarray(at, at + size) };
  });
  element("examples").replaceChildren(...examples.map((example) => {
    const item = make("li");
    const button = make("button", "", "example");
    button.type = "button";
    button.append(make("span", example.task), make("span", `${example.persona}, right section in ${ordinal(example.right.rank)} place`, "quiet"));
    button.addEventListener("click", () => {
      showExample(example);
      goToAnswer();
    });
    item.append(button);
    return item;
  }));
  showExample(examples[0]);
}

element("question").addEventListener("submit", (event) => {
  event.preventDefault();
  answerQuestion(element("persona").value.trim(), element("task").value.trim());
  goToAnswer();
});
element("files").addEventListener("change", (event) => chooseFiles(event.target.files));
element("guides").addEventListener("click", chooseGuides);
element("copy").addEventListener("click", copy);
element("cancel").addEventListener("click", () => {
  cancel();
  showWorking(null);
});

let dragDepth = 0;
const markDrop = (on) => element("drop").toggleAttribute("data-over", on);
addEventListener("dragenter", () => markDrop(++dragDepth > 0));
addEventListener("dragleave", () => markDrop(--dragDepth > 0));
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  dragDepth = 0;
  markDrop(false);
  chooseFiles(event.dataTransfer.files);
});

start().catch((problem) => showProblem(`The guides could not be loaded (${problem.message}). Check the connection and reload the page.`));
