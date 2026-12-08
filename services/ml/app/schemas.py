"""Pydantic v2 request and response schemas for the Autostep Mini ML service."""

from math import isfinite
from typing import Literal

from pydantic import BaseModel, Field, model_validator

DEFAULT_MODEL_NAME = "all-MiniLM-L6-v2"
DEFAULT_BATCH_SIZE = 64
# Tuned on 12-week operational activity logs (`all-MiniLM-L6-v2` cosine geometry):
# 0.58 merges natural wording paraphrases while keeping distinct workflows separate,
# and min_cluster_size=15 (~1+ occurrence/week) filters occasional ad-hoc task repeats into noise.
DEFAULT_DISTANCE_THRESHOLD = 0.58
DEFAULT_MIN_CLUSTER_SIZE = 15
REPRESENTATIVE_COUNT = 5


class HealthResponse(BaseModel):
    """Health-check response payload."""

    status: Literal["ok"]
    service: Literal["ml"]
    timestamp: str


class EmbedRequest(BaseModel):
    """Request payload for batched text embedding."""

    texts: list[str] = Field(
        ...,
        min_length=1,
        description="Non-empty list of input strings to embed.",
    )
    batch_size: int = Field(
        default=DEFAULT_BATCH_SIZE,
        ge=1,
        le=512,
        description="Mini-batch size used when encoding texts.",
    )


class EmbedResponse(BaseModel):
    """Response payload containing L2-normalized embedding vectors."""

    embeddings: list[list[float]] = Field(
        ...,
        description="L2-normalized embedding vectors aligned 1:1 with input texts.",
    )
    model: str = Field(..., description="Sentence-Transformers model identifier.")
    dimension: int = Field(..., ge=1, description="Dimensionality of each embedding vector.")


class ClusterRequest(BaseModel):
    """Request payload for cosine agglomerative clustering."""

    ids: list[str] = Field(
        ...,
        min_length=1,
        description="Unique item identifiers aligned 1:1 with embeddings.",
    )
    embeddings: list[list[float]] = Field(
        ...,
        min_length=1,
        description="Embedding vectors aligned 1:1 with ids.",
    )
    distance_threshold: float = Field(
        default=DEFAULT_DISTANCE_THRESHOLD,
        gt=0.0,
        lt=2.0,
        description=(
            "Cosine distance linkage threshold in (0, 2). Pairs of clusters whose average "
            "cosine distance exceeds this threshold are not merged."
        ),
    )
    min_cluster_size: int = Field(
        default=DEFAULT_MIN_CLUSTER_SIZE,
        ge=2,
        description="Minimum member count required for a cluster; smaller groups go to noise.",
    )

    @model_validator(mode="after")
    def validate_alignment_and_vectors(self) -> "ClusterRequest":
        """Ensure ids and embeddings have matching lengths, unique ids, and valid vectors."""
        if len(self.ids) != len(self.embeddings):
            msg = (
                f"Length mismatch: got {len(self.ids)} ids and "
                f"{len(self.embeddings)} embeddings."
            )
            raise ValueError(msg)

        if len(set(self.ids)) != len(self.ids):
            raise ValueError("All item ids in ClusterRequest must be unique.")

        first_dim = len(self.embeddings[0])
        if first_dim == 0:
            raise ValueError("Embedding vectors must be non-empty.")

        for idx, vec in enumerate(self.embeddings):
            if len(vec) != first_dim:
                msg = (
                    f"Embedding at index {idx} has dimension {len(vec)}, "
                    f"expected {first_dim}."
                )
                raise ValueError(msg)
            norm_sq = 0.0
            for value in vec:
                if not isfinite(value):
                    raise ValueError(f"Embedding at index {idx} contains non-finite values.")
                norm_sq += value * value
            if norm_sq <= 0.0:
                raise ValueError(f"Embedding at index {idx} has zero norm; cosine distance undefined.")

        return self


class ClusterGroup(BaseModel):
    """A discovered recurring-activity cluster with its centroid representatives."""

    cluster_id: int = Field(..., ge=0, description="Sequential 0-based cluster identifier.")
    size: int = Field(..., ge=2, description="Total number of items assigned to this cluster.")
    ids: list[str] = Field(..., description="All item ids belonging to this cluster.")
    representative_ids: list[str] = Field(
        ...,
        description="Up to 5 item ids closest (by cosine similarity) to the cluster centroid.",
    )


class ClusterResponse(BaseModel):
    """Response payload for agglomerative clustering with a noise bucket."""

    clusters: list[ClusterGroup] = Field(
        ...,
        description="Clusters meeting min_cluster_size, ordered by descending size.",
    )
    noise: list[str] = Field(
        ...,
        description="Item ids belonging to clusters smaller than min_cluster_size.",
    )
    distance_threshold: float = Field(..., description="Cosine distance threshold applied.")
    min_cluster_size: int = Field(..., description="Minimum cluster size applied.")
