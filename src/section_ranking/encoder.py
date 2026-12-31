"""Turns texts into vectors with all-MiniLM-L6-v2. Reads the model from disk and never from the network."""

import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import onnxruntime
from tokenizers import Tokenizer, Truncation

MODEL = Path(__file__).parent / "model"
LONGEST_TEXT = 256  # tokens, the length the model was made for
MOST_THREADS = 4  # each one needs about 20 MB


class Encoder:
    def __init__(self, folder=MODEL, file_name="model_quint8_avx2.onnx", threads=None):
        folder = Path(folder)
        if not (folder / file_name).exists():
            raise FileNotFoundError(f"{folder / file_name} is missing. Run python scripts/get_model.py")
        tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        tokenizer.truncation = Truncation(max_length=LONGEST_TEXT)
        tokenizer.padding = None
        self._tokenizer = tokenizer.compile()
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = 1  # several texts at the same time are faster than several threads for one
        # Without these two, the memory grows with the number of different text lengths.
        options.enable_cpu_mem_arena = False
        options.enable_mem_pattern = False
        self._threads = threads or min(MOST_THREADS, os.process_cpu_count())
        self._session = onnxruntime.InferenceSession(folder / file_name, options, providers=["CPUExecutionProvider"])

    def encode(self, texts):
        """Return one row of length 1 for each text, so that a dot product is the cosine similarity.

        Each text goes through the model on its own: the 8-bit version gives other values for the same text
        when a longer one stands in the same batch.
        """
        with ThreadPoolExecutor(self._threads) as pool:
            return np.stack(list(pool.map(self._encode, texts)))

    def _encode(self, text):
        encoding = self._tokenizer.encode(text)
        inputs = {
            "input_ids": np.array([encoding.ids], dtype=np.int64),
            "attention_mask": np.array([encoding.attention_mask], dtype=np.int64),
            "token_type_ids": np.array([encoding.type_ids], dtype=np.int64),
        }
        [tokens] = self._session.run(None, inputs)[0]
        vector = tokens.mean(axis=0)
        return vector / np.linalg.norm(vector)
