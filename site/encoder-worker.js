// Turns texts into vectors, like encoder.py: one text at a time, because the 8-bit model gives other values in a batch.
import * as ort from "./engine/ort.wasm.min.mjs";
import { Tokenizer } from "./engine/tokenizers.min.mjs";

const LONGEST_TEXT = 256; // tokens
const END_TOKEN = 102;

ort.env.wasm.numThreads = 1; // more need headers that GitHub Pages doesn't send, so the page starts several workers
ort.env.wasm.wasmPaths = new URL("./engine/", import.meta.url).href;

let tokenizer, session;

async function start({ tokenizerJson, model }) {
  tokenizer = new Tokenizer(tokenizerJson, {});
  session = await ort.InferenceSession.create(model, { enableCpuMemArena: false, enableMemPattern: false });
}

async function encode({ text }) {
  let { ids } = tokenizer.encode(text);
  if (ids.length > LONGEST_TEXT) ids = [...ids.slice(0, LONGEST_TEXT - 1), END_TOKEN];
  const tensor = (values) => new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
  const output = await session.run({
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1)),
    token_type_ids: tensor(ids.map(() => 0)),
  });
  const { data, dims } = output.last_hidden_state;
  const vector = new Float32Array(dims[2]);
  data.forEach((value, index) => { vector[index % vector.length] += value; });
  const length = Math.hypot(...vector);
  return vector.map((value) => value / length);
}

self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ answer: await (data.type === "start" ? start(data) : encode(data)) });
  } catch (problem) {
    self.postMessage({ failed: String(problem.message ?? problem) });
  }
};
