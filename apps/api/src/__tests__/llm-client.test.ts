import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatCompletion, ChatCompletionChunk } from "groq-sdk/resources/chat/completions.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createGroqLlmClient,
  type GroqSdkLike,
  type LlmChatMessage,
  type LlmToolDefinition
} from "../llm/client.js";

const SampleSchema = z.object({
  title: z.string().min(1),
  score: z.number().int().min(1).max(5)
});

function nonStreamResponse(
  content: string | null,
  toolCalls?: { id: string; name: string; arguments: string }[]
): ChatCompletion {
  return {
    id: "chatcmpl_test",
    object: "chat.completion",
    created: 1700000000,
    model: "llama-3.3-70b-versatile",
    choices: [
      {
        index: 0,
        logprobs: null,
        finish_reason: toolCalls && toolCalls.length > 0 ? "tool_calls" : "stop",
        message: {
          role: "assistant",
          content,
          ...(toolCalls
            ? {
                tool_calls: toolCalls.map((tc) => ({
                  id: tc.id,
                  type: "function" as const,
                  function: { name: tc.name, arguments: tc.arguments }
                }))
              }
            : {})
        }
      }
    ]
  };
}

async function* chunkStream(
  chunks: readonly ChatCompletionChunk[]
): AsyncIterable<ChatCompletionChunk> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

describe("Groq LlmClient (src/llm/client.ts)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("chatJson validates strict JSON, retries once on schema error, and caches hits on disk by prompt hash", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "autostep-llm-cache-"));
    tempDirs.push(cacheDir);

    const createMock = vi
      .fn()
      .mockResolvedValueOnce(nonStreamResponse('{"title":"Bad","score":99}'))
      .mockResolvedValueOnce(nonStreamResponse('{"title":"CRM Lead Sync","score":5}'));

    const sdk: GroqSdkLike = { chat: { completions: { create: createMock } } };
    const client = createGroqLlmClient({
      apiKey: "gsk_test_fake_key_123456",
      model: "llama-3.3-70b-versatile",
      sdkClient: sdk,
      cacheDir
    });

    const messages: LlmChatMessage[] = [
      { role: "system", content: "Return JSON." },
      { role: "user", content: "Score CRM sync." }
    ];

    const firstRes = await client.chatJson(messages, SampleSchema);
    expect(firstRes.ok).toBe(true);
    if (!firstRes.ok) return;
    expect(firstRes.value).toMatchObject({
      data: { title: "CRM Lead Sync", score: 5 },
      retried: true,
      cached: false,
      model: "llama-3.3-70b-versatile"
    });
    expect(createMock).toHaveBeenCalledTimes(2);

    // Second identical call hits disk cache without calling Groq again
    const secondRes = await client.chatJson(messages, SampleSchema);
    expect(secondRes.ok).toBe(true);
    if (!secondRes.ok) return;
    expect(secondRes.value).toMatchObject({
      data: { title: "CRM Lead Sync", score: 5 },
      retried: false,
      cached: true
    });
    expect(createMock).toHaveBeenCalledTimes(2);
  });

  it("backs off exponentially on 429 and 5xx errors and scrubs API keys from error messages", async () => {
    const err429 = Object.assign(new Error("Rate limit reached for gsk_supersecretkey999"), {
      status: 429
    });
    const err503 = Object.assign(new Error("Upstream 503 busy"), { status: 503 });

    const createMock = vi
      .fn()
      .mockRejectedValueOnce(err429)
      .mockRejectedValueOnce(err503)
      .mockResolvedValueOnce(nonStreamResponse('{"title":"Recovered","score":4}'));

    const delays: number[] = [];
    const client = createGroqLlmClient({
      apiKey: "gsk_supersecretkey999",
      sdkClient: { chat: { completions: { create: createMock } } },
      backoffBaseMs: 100,
      maxRetries: 3,
      randomImpl: () => 0,
      sleepImpl: async (ms) => {
        delays.push(ms);
      }
    });

    const res = await client.chatJson([{ role: "user", content: "Ping" }], SampleSchema);
    expect(res.ok).toBe(true);
    expect(delays).toEqual([100, 200]);
    expect(createMock).toHaveBeenCalledTimes(3);

    // Exhausted retries scrub secret tokens before returning error
    const always429 = createGroqLlmClient({
      apiKey: "gsk_supersecretkey999",
      sdkClient: {
        chat: {
          completions: {
            create: vi
              .fn()
              .mockRejectedValue(
                Object.assign(new Error("Invalid auth with gsk_supersecretkey999"), { status: 429 })
              )
          }
        }
      },
      backoffBaseMs: 10,
      maxRetries: 1,
      randomImpl: () => 0,
      sleepImpl: async () => undefined
    });
    const failed = await always429.chatJson([{ role: "user", content: "Fail" }], SampleSchema);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.message).not.toContain("gsk_supersecretkey999");
      expect(failed.error.message).toContain("[REDACTED_GROQ_KEY]");
    }
  });

  it("caps in-memory parallel LLM requests at 2 concurrent calls", async () => {
    let activeCalls = 0;
    let maxObserved = 0;

    const client = createGroqLlmClient({
      sdkClient: {
        chat: {
          completions: {
            create: async () => {
              activeCalls += 1;
              maxObserved = Math.max(maxObserved, activeCalls);
              await new Promise((r) => setTimeout(r, 25));
              activeCalls -= 1;
              return nonStreamResponse('{"title":"Ok","score":3}');
            }
          }
        }
      },
      maxConcurrent: 2
    });

    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        client.chatJson([{ role: "user", content: `Prompt ${i}` }], SampleSchema)
      )
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(maxObserved).toBe(2);
  });

  it("chatWithTools accumulates streamed text deltas and partial tool call arguments", async () => {
    const streamedDeltas: string[] = [];
    const sdk: GroqSdkLike = {
      chat: {
        completions: {
          create: async () =>
            chunkStream([
              {
                id: "chunk_1",
                object: "chat.completion.chunk",
                created: 1700000000,
                model: "llama-3.3-70b-versatile",
                choices: [{ index: 0, delta: { content: "Checking " }, finish_reason: null }]
              },
              {
                id: "chunk_2",
                object: "chat.completion.chunk",
                created: 1700000000,
                model: "llama-3.3-70b-versatile",
                choices: [
                  {
                    index: 0,
                    delta: {
                      content: "tools...",
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_1",
                          type: "function",
                          function: { name: "find_automation_candidates", arguments: '{"limit":' }
                        }
                      ]
                    },
                    finish_reason: null
                  }
                ]
              },
              {
                id: "chunk_3",
                object: "chat.completion.chunk",
                created: 1700000000,
                model: "llama-3.3-70b-versatile",
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [{ index: 0, function: { arguments: "3}" } }]
                    },
                    finish_reason: "tool_calls"
                  }
                ]
              }
            ])
        }
      }
    };

    const client = createGroqLlmClient({ sdkClient: sdk });
    const tools: LlmToolDefinition[] = [
      {
        type: "function",
        function: {
          name: "find_automation_candidates",
          description: "Find candidates",
          parameters: { type: "object", properties: { limit: { type: "integer" } } }
        }
      }
    ];

    const res = await client.chatWithTools([{ role: "user", content: "Top 3?" }], tools, {
      onTextDelta: (d) => streamedDeltas.push(d)
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(streamedDeltas).toEqual(["Checking ", "tools..."]);
    expect(res.value.content).toBe("Checking tools...");
    expect(res.value.finishReason).toBe("tool_calls");
    expect(res.value.toolCalls).toEqual([
      {
        id: "call_1",
        name: "find_automation_candidates",
        rawArguments: '{"limit":3}',
        inputObject: { limit: 3 }
      }
    ]);
  });
});
