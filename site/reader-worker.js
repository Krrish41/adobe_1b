// Reads PDFs with the Python outline engine and cuts them into sections and passages.
// scripts/build_site.py puts Pyodide, PDFium and the Python files into engine/.
import { loadPyodide } from "./engine/pyodide.mjs";

const PDFIUM = "pypdfium2-5.16.1-py3-none-pyemscripten_2026_0_wasm32.whl";
const folder = new URL("./engine/", import.meta.url).href;
let browser;

let size = 0; // bytes that have arrived

// All files come first, so that the page can say when the loading ends and the start of Python begins.
async function load(name) {
  const response = await fetch(folder + name);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  const parts = [];
  for (let body = response.body.getReader(), part = await body.read(); !part.done; part = await body.read()) {
    parts.push(part.value);
    size += part.value.length;
    self.postMessage({ progress: [size] });
  }
  return new Blob(parts).arrayBuffer();
}

async function start() {
  const names = ["pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", PDFIUM, "reader.zip"];
  const packed = (await Promise.all(names.map(load))).at(-1);
  self.postMessage({ progress: ["start"] });
  const python = await loadPyodide({ indexURL: folder });
  await python.loadPackage(folder + PDFIUM, { messageCallback: () => {} });
  python.unpackArchive(packed, "zip");
  browser = python.pyimport("browser");
}

function read({ name, bytes }) {
  return JSON.parse(browser.read(name, bytes, (done, all) => self.postMessage({ progress: [done, all] })));
}

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ answer: await (data.type === "start" ? start() : read(data)) });
  } catch (problem) {
    self.postMessage({ failed: String(problem.message ?? problem).trim().split("\n").pop() });
  }
};
