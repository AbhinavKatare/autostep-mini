"""Unit and endpoint tests for `/embed` and `/cluster` using small hand-made examples."""

import math

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.clustering import cluster_embeddings, select_representative_ids
from app.embeddings import SentenceTransformerEmbedder, l2_normalize_rows
from app.main import create_app


class StubEmbedder:
    """Lightweight deterministic embedder for fast unit testing of `/embed`."""

    def __init__(self) -> None:
        self.calls: list[tuple[list[str], int]] = []

    @property
    def model_name(self) -> str:
        return "stub-minilm-test"

    @property
    def dimension(self) -> int:
        return 3

    def embed(self, texts: list[str], batch_size: int = 64) -> list[list[float]]:
        self.calls.append((texts, batch_size))
        raw = np.array(
            [[float(len(t)), float(idx + 1), 1.0] for idx, t in enumerate(texts)],
            dtype=np.float32,
        )
        return l2_normalize_rows(raw).tolist()


def test_cluster_embeddings_separates_clusters_and_noise_bucket() -> None:
    """Hand-made 3D vectors: 7 symmetric near +X, 4 symmetric near +Y, and 2 isolated noise."""
    ids = [
        # Cluster A (7 items symmetric around [1, 0, 0]; a_center is exact centroid)
        "a_center",
        "a_1",
        "a_2",
        "a_3",
        "a_4",
        "a_5",
        "a_6",
        # Cluster B (4 items symmetric around [0, 1, 0])
        "b_center",
        "b_1",
        "b_2",
        "b_3",
        # Isolated noise items (1 near +Z, 1 near [-1, -1, 0])
        "n_1",
        "n_2",
    ]
    embeddings = [
        [1.0, 0.0, 0.0],
        [0.99, 0.05, 0.0],
        [0.99, -0.05, 0.0],
        [0.98, 0.0, 0.08],
        [0.98, 0.0, -0.08],
        [0.92, 0.22, 0.15],  # symmetric outer member 1
        [0.92, -0.22, -0.15],  # symmetric outer member 2
        [0.0, 1.0, 0.0],
        [0.04, 0.99, 0.0],
        [-0.04, 0.99, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, 0.0, 1.0],
        [-0.7, -0.7, 0.0],
    ]

    result = cluster_embeddings(
        ids=ids,
        embeddings=embeddings,
        distance_threshold=0.25,
        min_cluster_size=3,
    )

    assert len(result.clusters) == 2
    assert result.clusters[0].cluster_id == 0
    assert result.clusters[0].size == 7
    assert set(result.clusters[0].ids) == {
        "a_center",
        "a_1",
        "a_2",
        "a_3",
        "a_4",
        "a_5",
        "a_6",
    }
    # Top-5 representatives put exact centroid "a_center" first and exclude outer pair a_5/a_6
    assert len(result.clusters[0].representative_ids) == 5
    assert result.clusters[0].representative_ids[0] == "a_center"
    assert "a_5" not in result.clusters[0].representative_ids
    assert "a_6" not in result.clusters[0].representative_ids

    assert result.clusters[1].cluster_id == 1
    assert result.clusters[1].size == 4
    assert set(result.clusters[1].ids) == {"b_center", "b_1", "b_2", "b_3"}
    assert len(result.clusters[1].representative_ids) == 4
    assert result.clusters[1].representative_ids[0] in {"b_center", "b_3"}

    assert set(result.noise) == {"n_1", "n_2"}


def test_cluster_threshold_and_min_cluster_size_controls() -> None:
    """Verify distance_threshold controls merging and min_cluster_size sweeps small clusters."""
    ids = ["x1", "x2", "x3", "y1", "y2"]
    embeddings = [
        [1.0, 0.02, 0.0],
        [1.0, -0.02, 0.0],
        [0.99, 0.01, 0.0],
        [0.0, 1.0, 0.02],
        [0.0, 1.0, -0.02],
    ]

    # Pair {y1, y2} has size 2, so min_cluster_size=3 routes it to noise
    res_min3 = cluster_embeddings(ids, embeddings, distance_threshold=0.15, min_cluster_size=3)
    assert len(res_min3.clusters) == 1
    assert res_min3.clusters[0].ids == ["x1", "x2", "x3"]
    assert res_min3.noise == ["y1", "y2"]

    # Lowering min_cluster_size=2 keeps {y1, y2} as a second cluster
    res_min2 = cluster_embeddings(ids, embeddings, distance_threshold=0.15, min_cluster_size=2)
    assert len(res_min2.clusters) == 2
    assert res_min2.noise == []


def test_single_item_routes_to_noise() -> None:
    """Single-element input cannot form a cluster >= 2 and lands cleanly in noise."""
    result = cluster_embeddings(
        ids=["only_one"],
        embeddings=[[1.0, 0.0, 0.0]],
        distance_threshold=0.5,
        min_cluster_size=2,
    )
    assert result.clusters == []
    assert result.noise == ["only_one"]


def test_select_representative_ids_deterministic_tie_break() -> None:
    """Symmetric members with identical similarity to centroid break ties lexically by id."""
    vectors = l2_normalize_rows(
        np.array([[1.0, 0.5], [1.0, -0.5]], dtype=np.float32)
    )
    reps = select_representative_ids(["item_b", "item_a"], vectors, top_k=5)
    assert reps == ["item_a", "item_b"]


def test_fastapi_endpoints_with_stub_embedder() -> None:
    """Verify `/health`, `/embed`, and `/cluster` HTTP contracts and validation errors."""
    stub = StubEmbedder()
    app = create_app(embedder=stub)

    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["status"] == "ok"

        embed_res = client.post("/embed", json={"texts": ["alpha", "beta", "gamma"], "batch_size": 2})
        assert embed_res.status_code == 200
        body = embed_res.json()
        assert body["model"] == "stub-minilm-test"
        assert body["dimension"] == 3
        assert len(body["embeddings"]) == 3
        for vec in body["embeddings"]:
            norm = math.sqrt(sum(v * v for v in vec))
            assert norm == pytest.approx(1.0, abs=1e-5)

        # Validation error: mismatched ids vs embeddings lengths
        bad_cluster = client.post(
            "/cluster",
            json={"ids": ["a", "b"], "embeddings": [[1.0, 0.0]]},
        )
        assert bad_cluster.status_code == 422

        # Validation error: zero vector
        zero_vec = client.post(
            "/cluster",
            json={"ids": ["a", "b"], "embeddings": [[1.0, 0.0], [0.0, 0.0]]},
        )
        assert zero_vec.status_code == 422


@pytest.fixture(scope="module")
def real_embedder() -> SentenceTransformerEmbedder:
    """Load `all-MiniLM-L6-v2` once for semantic integration check."""
    return SentenceTransformerEmbedder()


def test_real_minilm_embeddings_and_paraphrase_similarity(
    real_embedder: SentenceTransformerEmbedder,
) -> None:
    """Verify `all-MiniLM-L6-v2` produces normalized 384-D vectors separating paraphrases."""
    texts = [
        "Weekly sales report formatting for regional leadership",
        "Format weekly sales pipeline spreadsheet numbers",
        "Key vendor PDF invoice totals into accounts payable sheet",
        "Debug flaky Docker CI build cache in checkout-service",
    ]
    vectors = real_embedder.embed(texts, batch_size=2)
    assert real_embedder.dimension == 384
    assert len(vectors) == 4

    arr = np.asarray(vectors, dtype=np.float32)
    norms = np.linalg.norm(arr, axis=1)
    for norm in norms.tolist():
        assert norm == pytest.approx(1.0, abs=1e-5)

    sales_paraphrase_sim = float(arr[0] @ arr[1])
    sales_vs_invoice_sim = float(arr[0] @ arr[2])
    sales_vs_docker_sim = float(arr[0] @ arr[3])

    assert sales_paraphrase_sim > 0.55
    assert sales_paraphrase_sim > sales_vs_invoice_sim + 0.15
    assert sales_paraphrase_sim > sales_vs_docker_sim + 0.30


def test_real_minilm_small_repo_clustering_with_tuned_thresholds(
    real_embedder: SentenceTransformerEmbedder,
) -> None:
    """Smaller real-repo datasets (<40 items) cluster cleanly when distance_threshold & min_cluster_size are adjusted."""
    items = [
        ("gh_issue_1", "Issue #1: Bump dependency versions in package.json"),
        ("gh_pr_1", "PR #2: Update npm dependencies to latest patch releases"),
        ("gh_commit_1", "Commit abc123: Upgrade workspace packages and lockfile"),
        ("gh_issue_2", "Issue #4: Fix flaky staging database migration timeout"),
        ("gh_pr_2", "PR #5: Increase timeout on staging schema migration script"),
        ("gh_commit_2", "Commit def456: Stabilize staging db migration retry timing"),
        ("gh_issue_3", "Issue #9: Document quarterly security audit sign-off steps"),
    ]
    ids = [item[0] for item in items]
    vectors = real_embedder.embed([item[1] for item in items], batch_size=8)

    # Default min_cluster_size=15 puts all 7 items into noise, whereas small-repo tuning discovers clusters.
    strict_res = cluster_embeddings(ids, vectors)
    assert strict_res.clusters == []
    assert len(strict_res.noise) == len(items)

    tuned_res = cluster_embeddings(
        ids,
        vectors,
        distance_threshold=0.68,
        min_cluster_size=2,
    )
    assert len(tuned_res.clusters) >= 2
    assert "gh_issue_3" in tuned_res.noise

