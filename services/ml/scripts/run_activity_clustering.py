"""Run `/embed` and `/cluster` against `/data/activity.json` and print discovered clusters."""

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

SERVICE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_ROOT.parent.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from app.main import create_app  # noqa: E402
from app.schemas import (  # noqa: E402
    DEFAULT_DISTANCE_THRESHOLD,
    DEFAULT_MIN_CLUSTER_SIZE,
)


def format_activity_text(record: dict[str, Any]) -> str:
    """Combine title and description into a single semantic input string."""
    return f"{record['title']}. {record['description']}"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Embed and cluster /data/activity.json using the FastAPI ML service."
    )
    parser.add_argument(
        "--activity-path",
        type=Path,
        default=REPO_ROOT / "data" / "activity.json",
        help="Path to activity.json",
    )
    parser.add_argument(
        "--labels-path",
        type=Path,
        default=REPO_ROOT / "data" / "activity.labels.json",
        help="Optional path to ground-truth activity.labels.json for verification",
    )
    parser.add_argument(
        "--distance-threshold",
        type=float,
        default=DEFAULT_DISTANCE_THRESHOLD,
        help=f"Cosine distance threshold (default: {DEFAULT_DISTANCE_THRESHOLD})",
    )
    parser.add_argument(
        "--min-cluster-size",
        type=int,
        default=DEFAULT_MIN_CLUSTER_SIZE,
        help=f"Minimum cluster size before routing to noise (default: {DEFAULT_MIN_CLUSTER_SIZE})",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    records: list[dict[str, Any]] = json.loads(args.activity_path.read_text(encoding="utf-8"))
    records_by_id: dict[str, dict[str, Any]] = {r["id"]: r for r in records}

    labels_by_id: dict[str, str | None] = {}
    if args.labels_path.exists():
        raw_labels: list[dict[str, Any]] = json.loads(
            args.labels_path.read_text(encoding="utf-8")
        )
        labels_by_id = {entry["id"]: entry["pattern"] for entry in raw_labels}

    ids = [r["id"] for r in records]
    texts = [format_activity_text(r) for r in records]

    application = create_app()
    with TestClient(application) as client:
        embed_res = client.post("/embed", json={"texts": texts, "batch_size": 64})
        embed_res.raise_for_status()
        embeddings: list[list[float]] = embed_res.json()["embeddings"]

        cluster_res = client.post(
            "/cluster",
            json={
                "ids": ids,
                "embeddings": embeddings,
                "distance_threshold": args.distance_threshold,
                "min_cluster_size": args.min_cluster_size,
            },
        )
        cluster_res.raise_for_status()
        clustered = cluster_res.json()

    clusters: list[dict[str, Any]] = clustered["clusters"]
    noise_ids: list[str] = clustered["noise"]
    clustered_count = sum(c["size"] for c in clusters)

    print(
        f"=== Activity Clustering Results ===\n"
        f"Total records      : {len(records)}\n"
        f"Distance threshold : {clustered['distance_threshold']}\n"
        f"Min cluster size   : {clustered['min_cluster_size']}\n"
        f"Clusters found     : {len(clusters)} ({clustered_count} items)\n"
        f"Noise bucket       : {len(noise_ids)} items\n"
    )

    for cluster in clusters:
        cid = cluster["cluster_id"]
        member_ids: list[str] = cluster["ids"]
        rep_ids: list[str] = cluster["representative_ids"]

        tools = Counter(records_by_id[mid]["tool_source"] for mid in member_ids)
        teams = Counter(records_by_id[mid]["team"] for mid in member_ids)
        tools_str = ", ".join(f"{k}:{v}" for k, v in tools.most_common())
        teams_str = ", ".join(f"{k}:{v}" for k, v in teams.most_common())

        gt_line = ""
        if labels_by_id:
            gt_counts = Counter(labels_by_id.get(mid) or "noise" for mid in member_ids)
            top_label, top_count = gt_counts.most_common(1)[0]
            purity = (top_count / len(member_ids)) * 100.0
            gt_line = f" | ground-truth: {top_label} ({top_count}/{len(member_ids)}, {purity:.1f}% purity)"

        print(f"Cluster #{cid} — size={cluster['size']} | teams=[{teams_str}] | tools=[{tools_str}]{gt_line}")
        print("  Top-5 representative activities (closest to centroid):")
        for rep_id in rep_ids:
            rec = records_by_id[rep_id]
            print(f"    - [{rep_id}] ({rec['team']} / {rec['tool_source']}) {rec['title']}")
        print()

    if labels_by_id:
        noise_gt = Counter(labels_by_id.get(nid) or "noise" for nid in noise_ids)
        true_noise_in_bucket = noise_gt.get("noise", 0)
        print(
            f"Noise bucket breakdown: {true_noise_in_bucket}/{len(noise_ids)} are ground-truth one-off noise "
            f"({dict(noise_gt)})"
        )


if __name__ == "__main__":
    main()
