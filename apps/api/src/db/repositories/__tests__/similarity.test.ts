import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseClient } from "../../client.js";
import { insertActivities } from "../activities.repo.js";
import {
  bufferToEmbedding,
  embeddingToBuffer,
  loadEmbeddings,
  setActivityEmbedding,
  setActivityEmbeddings
} from "../embeddings.js";
import { cosineSimilarity, findSimilarActivities } from "../similarity.js";
import { createTestDb, makeActivity, seedRunAndClusters } from "./helpers.js";

describe("embeddings and cosine similarity", () => {
  let client: DatabaseClient;

  beforeEach(() => {
    client = createTestDb();
  });

  afterEach(() => {
    client.sqlite.close();
  });

  it("computes cosineSimilarity for identical, orthogonal, opposite, and invalid vectors", () => {
    const identical = cosineSimilarity(new Float32Array([1, 2, 3]), new Float32Array([2, 4, 6]));
    expect(identical.ok).toBe(true);
    if (identical.ok) {
      expect(identical.value).toBeCloseTo(1, 6);
    }

    const orthogonal = cosineSimilarity(new Float32Array([1, 0, 0]), new Float32Array([0, 1, 0]));
    expect(orthogonal.ok).toBe(true);
    if (orthogonal.ok) {
      expect(orthogonal.value).toBeCloseTo(0, 6);
    }

    const opposite = cosineSimilarity(new Float32Array([1, -2]), new Float32Array([-1, 2]));
    expect(opposite.ok).toBe(true);
    if (opposite.ok) {
      expect(opposite.value).toBeCloseTo(-1, 6);
    }

    const mismatch = cosineSimilarity(new Float32Array([1, 2]), new Float32Array([1, 2, 3]));
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) {
      expect(mismatch.error.kind).toBe("invalid_input");
    }

    const zeroVec = cosineSimilarity(new Float32Array([0, 0, 0]), new Float32Array([1, 2, 3]));
    expect(zeroVec.ok).toBe(false);
    if (!zeroVec.ok) {
      expect(zeroVec.error.kind).toBe("invalid_input");
    }
  });

  it("round-trips Float32Array through Buffer and SQLite, including unaligned views", () => {
    const sample = new Float32Array([0.1, -2.5, 3e-7, 1e6]);
    const buf = embeddingToBuffer(sample);
    const decoded = bufferToEmbedding(buf);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(Array.from(decoded.value)).toEqual(Array.from(sample));
    }

    // Unaligned source buffer: 1-byte offset inside a 17-byte buffer
    const raw = Buffer.alloc(17);
    buf.copy(raw, 1);
    const unalignedSlice = raw.subarray(1, 17);
    expect(unalignedSlice.byteOffset % 4).toBe(1);
    const unalignedDecoded = bufferToEmbedding(unalignedSlice);
    expect(unalignedDecoded.ok).toBe(true);
    if (unalignedDecoded.ok) {
      expect(Array.from(unalignedDecoded.value)).toEqual(Array.from(sample));
    }

    // Bad byte length (6 bytes)
    const badLen = bufferToEmbedding(Buffer.alloc(6));
    expect(badLen.ok).toBe(false);
    if (!badLen.ok) {
      expect(badLen.error.kind).toBe("invalid_input");
    }

    // DB round-trip + not_found on unknown id
    insertActivities(client.db, [makeActivity({ id: "act_0001" })]);
    const setRes = setActivityEmbedding(client.db, "act_0001", sample);
    expect(setRes).toEqual({ ok: true, value: undefined });

    const loaded = loadEmbeddings(client.db);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.value.length).toBe(1);
      expect(loaded.value[0]?.activityId).toBe("act_0001");
      expect(Array.from(loaded.value[0]?.embedding ?? [])).toEqual(Array.from(sample));
    }

    const missing = setActivityEmbedding(client.db, "act_missing", sample);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.kind).toBe("not_found");
    }
  });

  it("finds top-k similar activities with filters, tie-breaks, and validation", () => {
    const [c1, c2] = seedRunAndClusters(client.db, 2);
    if (c1 === undefined || c2 === undefined) {
      throw new Error("Expected 2 seeded clusters");
    }

    insertActivities(client.db, [
      makeActivity({ id: "act_0001", clusterId: c1, title: "Exact match" }),
      makeActivity({ id: "act_0002", clusterId: c1, title: "Close match" }),
      makeActivity({ id: "act_0003", clusterId: c2, title: "Tie A" }),
      makeActivity({ id: "act_0004", clusterId: c2, title: "Tie B" }),
      makeActivity({ id: "act_0005", clusterId: c1, title: "Orthogonal" }),
      makeActivity({ id: "act_0006", clusterId: c1, title: "Null embedding" }),
      makeActivity({ id: "act_0007", clusterId: c1, title: "Wrong dimension 2d" })
    ]);

    const batchRes = setActivityEmbeddings(client.db, [
      { activityId: "act_0001", embedding: new Float32Array([1, 0, 0]) },
      { activityId: "act_0002", embedding: new Float32Array([0.9, 0.4, 0]) },
      { activityId: "act_0003", embedding: new Float32Array([0.6, 0.8, 0]) },
      { activityId: "act_0004", embedding: new Float32Array([0.6, 0.8, 0]) },
      { activityId: "act_0005", embedding: new Float32Array([0, 1, 0]) },
      { activityId: "act_0007", embedding: new Float32Array([1, 0]) }
    ]);
    expect(batchRes).toEqual({ ok: true, value: 6 });

    const query = new Float32Array([1, 0, 0]);

    const top4 = findSimilarActivities(client.db, query, { k: 4 });
    expect(top4.ok).toBe(true);
    if (top4.ok) {
      expect(top4.value.map((r) => r.activityId)).toEqual([
        "act_0001",
        "act_0002",
        "act_0003",
        "act_0004"
      ]);
      expect(top4.value[0]?.score).toBeCloseTo(1, 5);
      expect(top4.value[2]?.score).toBeCloseTo(0.6, 5);
      expect(top4.value[3]?.score).toBeCloseTo(0.6, 5);
    }

    const filtered = findSimilarActivities(client.db, query, {
      k: 5,
      clusterId: c1,
      excludeIds: ["act_0001"],
      minScore: 0.5
    });
    expect(filtered.ok).toBe(true);
    if (filtered.ok) {
      expect(filtered.value.map((r) => r.activityId)).toEqual(["act_0002"]);
    }

    const badK = findSimilarActivities(client.db, query, { k: 0 });
    expect(badK.ok).toBe(false);
    if (!badK.ok) {
      expect(badK.error.kind).toBe("invalid_input");
    }

    const zeroQuery = findSimilarActivities(client.db, new Float32Array([0, 0, 0]), { k: 3 });
    expect(zeroQuery.ok).toBe(false);
    if (!zeroQuery.ok) {
      expect(zeroQuery.error.kind).toBe("invalid_input");
    }
  });
});
