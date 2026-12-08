import { describe, expect, it } from "vitest";
import { createMlClient } from "../clients/ml-client.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("createMlClient", () => {
  it("calls POST /embed and converts embeddings to Float32Array", async () => {
    let capturedUrl = "";
    let capturedBody: unknown;

    const client = createMlClient({
      baseUrl: "http://127.0.0.1:8000/",
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return jsonResponse({
          embeddings: [
            [0.5, 0.5, 0.7071],
            [1.0, 0.0, 0.0]
          ],
          model: "all-MiniLM-L6-v2",
          dimension: 3
        });
      }
    });

    const res = await client.embed({ texts: ["hello", "world"], batchSize: 32 });
    expect(capturedUrl).toBe("http://127.0.0.1:8000/embed");
    expect(capturedBody).toEqual({ texts: ["hello", "world"], batch_size: 32 });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.model).toBe("all-MiniLM-L6-v2");
      expect(res.value.dimension).toBe(3);
      expect(res.value.embeddings.length).toBe(2);
      expect(res.value.embeddings[0]).toBeInstanceOf(Float32Array);
    }
  });

  it("calls POST /cluster and maps snake_case response to camelCase", async () => {
    const client = createMlClient({
      baseUrl: "http://127.0.0.1:8000",
      fetchImpl: async () =>
        jsonResponse({
          clusters: [
            {
              cluster_id: 0,
              size: 2,
              ids: ["act_0001", "act_0002"],
              representative_ids: ["act_0001", "act_0002"]
            }
          ],
          noise: ["act_0003"],
          distance_threshold: 0.58,
          min_cluster_size: 2
        })
    });

    const res = await client.cluster({
      ids: ["act_0001", "act_0002", "act_0003"],
      embeddings: [
        new Float32Array([1, 0]),
        new Float32Array([0.99, 0.01]),
        new Float32Array([0, 1])
      ],
      distanceThreshold: 0.58,
      minClusterSize: 2
    });

    expect(res).toEqual({
      ok: true,
      value: {
        clusters: [
          {
            clusterId: 0,
            size: 2,
            ids: ["act_0001", "act_0002"],
            representativeIds: ["act_0001", "act_0002"]
          }
        ],
        noise: ["act_0003"],
        distanceThreshold: 0.58,
        minClusterSize: 2
      }
    });
  });

  it("retries transient 503 responses with exponential backoff and succeeds", async () => {
    let attempts = 0;
    const delays: number[] = [];

    const client = createMlClient({
      baseUrl: "http://127.0.0.1:8000",
      maxRetries: 2,
      retryBaseDelayMs: 50,
      sleepImpl: async (ms) => {
        delays.push(ms);
      },
      fetchImpl: async () => {
        attempts += 1;
        if (attempts < 3) {
          return new Response("Service unavailable", { status: 503 });
        }
        return jsonResponse({
          embeddings: [[1.0, 0.0]],
          model: "all-MiniLM-L6-v2",
          dimension: 2
        });
      }
    });

    const res = await client.embed({ texts: ["retry me"] });
    expect(res.ok).toBe(true);
    expect(attempts).toBe(3);
    expect(delays).toEqual([50, 100]);
  });

  it("does not retry 422 validation errors", async () => {
    let attempts = 0;

    const client = createMlClient({
      baseUrl: "http://127.0.0.1:8000",
      maxRetries: 3,
      sleepImpl: async () => {},
      fetchImpl: async () => {
        attempts += 1;
        return new Response("Unprocessable Entity", { status: 422 });
      }
    });

    const res = await client.embed({ texts: ["bad"] });
    expect(attempts).toBe(1);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.kind).toBe("http_error");
      expect(res.error.statusCode).toBe(422);
    }
  });

  it("aborts timed-out requests and returns timeout error after retries", async () => {
    let attempts = 0;

    const client = createMlClient({
      baseUrl: "http://127.0.0.1:8000",
      timeoutMs: 25,
      maxRetries: 1,
      retryBaseDelayMs: 1,
      sleepImpl: async () => {},
      fetchImpl: async (_url, init) => {
        attempts += 1;
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            reject(abortErr);
          });
        });
      }
    });

    const res = await client.embed({ texts: ["slow"] });
    expect(attempts).toBe(2);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.kind).toBe("timeout");
    }
  });
});
