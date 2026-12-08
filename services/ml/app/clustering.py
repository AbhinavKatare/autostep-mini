"""Agglomerative cosine clustering with centroid representative selection."""

import numpy as np
from numpy.typing import NDArray
from sklearn.cluster import AgglomerativeClustering

from app.embeddings import l2_normalize_rows
from app.schemas import (
    DEFAULT_DISTANCE_THRESHOLD,
    DEFAULT_MIN_CLUSTER_SIZE,
    REPRESENTATIVE_COUNT,
    ClusterGroup,
    ClusterResponse,
)


def select_representative_ids(
    member_ids: list[str],
    member_vectors: NDArray[np.float32],
    top_k: int = REPRESENTATIVE_COUNT,
) -> list[str]:
    """Return up to `top_k` item IDs closest in cosine similarity to the cluster centroid.

    Each member vector is assumed to be L2-normalized. The centroid is computed as the
    L2-normalized mean of the member vectors (the spherical k-means / von Mises-Fisher MLE
    mean direction), and members are ranked by descending cosine similarity with deterministic
    lexical tie-breaking on item ID.
    """
    mean_vec = np.mean(member_vectors, axis=0)
    centroid_norm = float(np.linalg.norm(mean_vec))
    centroid = mean_vec / centroid_norm if centroid_norm > 0.0 else mean_vec

    similarities = member_vectors @ centroid
    ranked_indices = sorted(
        range(len(member_ids)),
        key=lambda idx: (-round(float(similarities[idx]), 7), member_ids[idx]),
    )
    chosen = ranked_indices[: min(top_k, len(member_ids))]
    return [member_ids[idx] for idx in chosen]


def cluster_embeddings(
    ids: list[str],
    embeddings: list[list[float]],
    distance_threshold: float = DEFAULT_DISTANCE_THRESHOLD,
    min_cluster_size: int = DEFAULT_MIN_CLUSTER_SIZE,
) -> ClusterResponse:
    """Cluster semantic embeddings using agglomerative clustering with cosine distance.

    Algorithm choice:
    1. Unknown `k`: Recurring operational workflows vary in count across teams and date windows.
       Hierarchical agglomerative clustering with `n_clusters=None` and `distance_threshold`
       discovers the number of clusters directly from semantic cohesion rather than forcing `k`.
    2. Cosine distance (`1 - cos(u, v)`): Sentence-Transformer embeddings encode meaning in
       vector direction rather than magnitude; cosine distance directly measures semantic
       paraphrase closeness across varied wording.
    3. Average linkage (`linkage="average"`): Avoids single-linkage chaining through noisy
       one-off tasks while supporting non-Euclidean cosine geometry (unlike Ward linkage). Two
       groups merge only when all cross-group pairs remain close on average.
    4. Small-cluster `"noise"` bucket (`min_cluster_size`): Ad-hoc tasks (~40% of real work
       logs) form singletons or tiny groups that fail `min_cluster_size` and are routed to the
       `noise` list, cleanly isolating high-frequency automation candidates.
    """
    if len(ids) == 1:
        return ClusterResponse(
            clusters=[],
            noise=[ids[0]],
            distance_threshold=distance_threshold,
            min_cluster_size=min_cluster_size,
        )

    matrix = l2_normalize_rows(np.asarray(embeddings, dtype=np.float32))
    model = AgglomerativeClustering(
        n_clusters=None,
        metric="cosine",
        linkage="average",
        distance_threshold=distance_threshold,
    )
    raw_labels: NDArray[np.int64] = model.fit_predict(matrix)

    indices_by_label: dict[int, list[int]] = {}
    for item_idx, raw_label in enumerate(raw_labels.tolist()):
        indices_by_label.setdefault(int(raw_label), []).append(item_idx)

    kept_groups: list[tuple[list[str], NDArray[np.float32]]] = []
    noise_indices: list[int] = []

    for member_indices in indices_by_label.values():
        if len(member_indices) < min_cluster_size:
            noise_indices.extend(member_indices)
            continue
        member_ids = [ids[i] for i in member_indices]
        member_vectors = matrix[member_indices]
        kept_groups.append((member_ids, member_vectors))

    # Order clusters deterministically: largest first, then by first lexical member id
    kept_groups.sort(key=lambda group: (-len(group[0]), min(group[0])))

    clusters: list[ClusterGroup] = []
    for cluster_id, (member_ids, member_vectors) in enumerate(kept_groups):
        representatives = select_representative_ids(member_ids, member_vectors)
        clusters.append(
            ClusterGroup(
                cluster_id=cluster_id,
                size=len(member_ids),
                ids=member_ids,
                representative_ids=representatives,
            )
        )

    noise_ids = [ids[i] for i in sorted(noise_indices)]
    return ClusterResponse(
        clusters=clusters,
        noise=noise_ids,
        distance_threshold=distance_threshold,
        min_cluster_size=min_cluster_size,
    )
