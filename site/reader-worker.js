// Reads PDFs with the Python outline engine and cuts them into sections and passages.
// scripts/build_site.py puts Pyodide, PDFium and the Python files into engine/.
import { loadPyodide } from "./engine/pyodide.mjs";

const PDFIUM = "pypdfium2-5.16.1-py3-none-pyemscripten_2026_0_wasm32.whl";
const folder = new URL("./engine/", import.meta.url).href;
let browser;

async function start() {
  const python = await loadPyodide({ indexURL: folder });
  await python.loadPackage(folder + PDFIUM, { messageCallback: () => {} });
  const packed = await fetch(folder + "reader.zip");
  if (!packed.ok) throw new Error(`reader.zip: ${packed.status}`);
  python.unpackArchive(await packed.arrayBuffer(), "zip");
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
