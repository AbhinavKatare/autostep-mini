"""Sentence-Transformers embedding service with scikit-learn fallback when PyTorch is unavailable."""

import logging
import os
from pathlib import Path
from typing import Protocol

import numpy as np
from numpy.typing import NDArray
from sklearn.feature_extraction.text import HashingVectorizer

from app.schemas import DEFAULT_BATCH_SIZE, DEFAULT_MODEL_NAME

logger = logging.getLogger(__name__)
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

DEFAULT_CACHE_DIR = Path(__file__).resolve().parent.parent / ".cache"


class TextEmbedder(Protocol):
    """Protocol implemented by both the production model and lightweight test stubs."""

    @property
    def model_name(self) -> str:
        """Identifier of the underlying embedding model."""

    @property
    def dimension(self) -> int:
        """Output vector dimensionality."""

    def embed(self, texts: list[str], batch_size: int = DEFAULT_BATCH_SIZE) -> list[list[float]]:
        """Encode texts in batches and return L2-normalized float vectors."""


def l2_normalize_rows(matrix: NDArray[np.float32]) -> NDArray[np.float32]:
    """Normalize each row of a 2D array to unit L2 norm (leaving zero rows unchanged)."""
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    safe_norms = np.where(norms > 0.0, norms, 1.0)
    return (matrix / safe_norms).astype(np.float32)


def _load_sentence_transformer(model_name: str, cache_dir: Path) -> object:
    """Load SentenceTransformer from local cache first if populated, falling back to download."""
    from sentence_transformers import SentenceTransformer

    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_str = str(cache_dir)
    if any(cache_dir.iterdir()):
        try:
            return SentenceTransformer(model_name, cache_folder=cache_str, local_files_only=True)
        except Exception:
            pass
    return SentenceTransformer(model_name, cache_folder=cache_str)


class SklearnHashingEmbedder:
    """384-dim L2-normalized n-gram hashing embedder used when PyTorch cannot load locally."""

    def __init__(self, dimension: int = 384) -> None:
        self._dimension = dimension
        self._model_name = "sklearn-hashing-384-fallback"
        self._vectorizer = HashingVectorizer(
            n_features=dimension,
            ngram_range=(1, 2),
            alternate_sign=False,
            norm="l2",
        )

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def dimension(self) -> int:
        return self._dimension

    def embed(self, texts: list[str], batch_size: int = DEFAULT_BATCH_SIZE) -> list[list[float]]:
        del batch_size
        if not texts:
            return []
        matrix = self._vectorizer.transform(texts).toarray().astype(np.float32)
        normalized = l2_normalize_rows(matrix)
        return normalized.tolist()


def create_default_embedder() -> TextEmbedder:
    """Load SentenceTransformerEmbedder, falling back to SklearnHashingEmbedder on DLL/load errors."""
    try:
        return SentenceTransformerEmbedder()
    except (OSError, ImportError, RuntimeError) as exc:
        logger.warning(
            "SentenceTransformer unavailable (%s); using SklearnHashingEmbedder(384) fallback.",
            exc,
        )
        return SklearnHashingEmbedder()


class SentenceTransformerEmbedder:
    """Batched, L2-normalized text embedder backed by `sentence-transformers`.

    Algorithm choice:
    `all-MiniLM-L6-v2` maps short work-activity titles and descriptions into a compact
    384-dimensional semantic space trained with contrastive cosine objectives. Loading the
    model once during FastAPI lifespan startup avoids per-request weight initialization, and
    batched encoding (`batch_size=64`) maximizes vectorized CPU/GPU throughput. Output vectors
    are L2-normalized so downstream cosine similarity reduces to a dot product.
    """

    def __init__(
        self,
        model_name: str = DEFAULT_MODEL_NAME,
        cache_dir: Path | None = None,
    ) -> None:
        resolved_cache = cache_dir or Path(
            os.environ.get("MODEL_CACHE_DIR", str(DEFAULT_CACHE_DIR))
        )
        self._model_name = model_name
        self._model = _load_sentence_transformer(model_name, resolved_cache)
        dim = self._model.get_sentence_embedding_dimension()
        if dim is None:
            raise RuntimeError(f"Model {model_name} did not report an embedding dimension.")
        self._dimension = int(dim)

    @property
    def model_name(self) -> str:
        return self._model_name

    @property
    def dimension(self) -> int:
        return self._dimension

    def embed(self, texts: list[str], batch_size: int = DEFAULT_BATCH_SIZE) -> list[list[float]]:
        """Encode `texts` in mini-batches and return unit-length embedding vectors."""
        if not texts:
            return []

        encoded = self._model.encode(
            texts,
            batch_size=batch_size,
            normalize_embeddings=True,
            convert_to_numpy=True,
            show_progress_bar=False,
        )
        normalized = l2_normalize_rows(np.asarray(encoded, dtype=np.float32))
        return normalized.tolist()
