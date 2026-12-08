"""FastAPI application exposing `/health`, `/embed`, and `/cluster`."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, Request

from app.clustering import cluster_embeddings
from app.embeddings import TextEmbedder, create_default_embedder
from app.schemas import (
    ClusterRequest,
    ClusterResponse,
    EmbedRequest,
    EmbedResponse,
    HealthResponse,
)


def build_health_response() -> HealthResponse:
    """Construct an ISO-8601 UTC health payload."""
    now_iso = datetime.now(tz=UTC).isoformat()
    return HealthResponse(status="ok", service="ml", timestamp=now_iso)


def create_app(embedder: TextEmbedder | None = None) -> FastAPI:
    """Create the FastAPI application, loading the embedding model once at startup."""

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        application.state.embedder = embedder or create_default_embedder()
        yield

    application = FastAPI(
        title="Autostep Mini ML Service",
        version="0.1.0",
        docs_url="/docs",
        lifespan=lifespan,
    )

    @application.get("/health", response_model=HealthResponse)
    async def health_check() -> HealthResponse:
        """Return service liveness status."""
        return build_health_response()

    @application.post("/embed", response_model=EmbedResponse)
    async def embed_texts(payload: EmbedRequest, request: Request) -> EmbedResponse:
        """Encode input strings in batches into L2-normalized semantic embeddings."""
        active_embedder: TextEmbedder = request.app.state.embedder
        vectors = active_embedder.embed(payload.texts, batch_size=payload.batch_size)
        return EmbedResponse(
            embeddings=vectors,
            model=active_embedder.model_name,
            dimension=active_embedder.dimension,
        )

    @application.post("/cluster", response_model=ClusterResponse)
    async def cluster_items(payload: ClusterRequest) -> ClusterResponse:
        """Cluster item embeddings with cosine agglomerative clustering and a noise bucket."""
        return cluster_embeddings(
            ids=payload.ids,
            embeddings=payload.embeddings,
            distance_threshold=payload.distance_threshold,
            min_cluster_size=payload.min_cluster_size,
        )

    return application


app = create_app()
