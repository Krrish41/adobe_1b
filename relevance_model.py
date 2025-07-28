import numpy as np
from sentence_transformers import SentenceTransformer

def load_model():
    model_name = "sentence-transformers/all-MiniLM-L6-v2"  
    model = SentenceTransformer(model_name)
    return model



def embed_texts(model, texts):
    # Encode list of texts to vectors
    embeddings = model.encode(texts, convert_to_numpy=True, show_progress_bar=False)
    return embeddings

def cosine_similarity(vec1, vec2):
    # Compute cosine similarity between two numpy arrays
    norm1 = np.linalg.norm(vec1)
    norm2 = np.linalg.norm(vec2)
    if norm1 == 0 or norm2 == 0:
        return 0.0
    return np.dot(vec1, vec2) / (norm1 * norm2)
