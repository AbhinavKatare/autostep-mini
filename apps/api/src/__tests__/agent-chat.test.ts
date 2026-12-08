import { toOpenAiTools } from "@autostep-mini/tools";
import type { ChatCompletionChunk } from "groq-sdk/resources/chat/completions.js";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { insertActivities } from "../db/repositories/activities.repo.js";
import { createAnalysisRun } from "../db/repositories/analysis-runs.repo.js";
import { insertClusters } from "../db/repositories/clusters.repo.js";
import { upsertOpportunities } from "../db/repositories/opportunities.repo.js";
import { createTestDb, makeActivity } from "../db/repositories/__tests__/helpers.js";
import type { GroqSdkLike } from "../llm/client.js";
import { buildServer } from "../server.js";
import { AgentSessionStore } from "../services/agent-memory.js";

interface ParsedSseEvent {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

function parseSseStream(payload: string): ParsedSseEvent[] {
  const blocks = payload
    .split(/\r?\n\r?\n/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);

  return blocks.map((block) => {
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        eventName = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }
    return {
      event: eventName,
      data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>
    };
  });
}

async function* streamChunks(
  chunks: readonly ChatCompletionChunk[]
): AsyncIterable<ChatCompletionChunk> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

function makeChunk(
  delta: ChatCompletionChunk.Choice["delta"],
  finishReason: ChatCompletionChunk.Choice["finish_reason"] = null
): ChatCompletionChunk {
  return {
    id: "chatcmpl_stream",
    object: "chat.completion.chunk",
    created: 1700000000,
    model: "llama-3.3-70b-versatile",
    choices: [{ index: 0, delta, finish_reason: finishReason }]
  };
}

function seedOpportunityData(db: DatabaseClient["db"]): { readonly opportunityId: number } {
  const runRes = createAnalysisRun(db, { source: "test" });
  if (!runRes.ok) throw runRes.error;

  const clusterRes = insertClusters(db, [
    {
      label: "Manual CRM Lead Entry",
      summary: "Sales team manually copies webform leads into CRM.",
      taskCount: 2,
      totalMinutes: 40,
      weeklyHours: 0.33,
      easeScore: 5,
      rationale: "Direct webhook integration supported",
      status: "candidate",
      analysisRunId: runRes.value.id
    }
  ]);
  if (!clusterRes.ok) throw clusterRes.error;
  const cluster = clusterRes.value[0];
  if (!cluster) throw new Error("Expected seeded cluster");

  const insertActRes = insertActivities(db, [
    makeActivity({
      id: "act_agent_1",
      team: "Sales",
      person: "Maya",
      toolSource: "Email",
      title: "Copy webform lead into CRM",
      description: "Manually copy lead contact fields from email alert into CRM",
      minutesSpent: 20,
      clusterId: cluster.id
    }),
    makeActivity({
      id: "act_agent_2",
      team: "Sales",
      person: "Maya",
      toolSource: "Google Sheets",
      title: "Copy webform lead into CRM",
      description: "Manually copy lead contact fields from email alert into CRM",
      minutesSpent: 20,
      clusterId: cluster.id
    })
  ]);
  if (!insertActRes.ok) throw insertActRes.error;

  const oppRes = upsertOpportunities(db, [
    {
      clusterId: cluster.id,
      rank: 1,
      score: 0.85,
      frequencyPerWeek: 4,
      avgMinutes: 20,
      estimatedWeeklySavingsHours: 1.07
    }
  ]);
  if (!oppRes.ok) throw oppRes.error;
  const opp = oppRes.value[0];
  if (!opp) throw new Error("Expected seeded opportunity");

  return { opportunityId: opp.id };
}

describe("POST /api/v1/agent/chat (Groq SSE tool-use loop)", () => {
  const openDbs: DatabaseClient[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.sqlite.close();
    }
  });

  function setupConfig() {
    const cfg = loadConfig({ NODE_ENV: "test", GROQ_MODEL: "llama-3.3-70b-versatile" });
    if (!cfg.ok) throw new Error(cfg.error);
    return cfg.value;
  }

  it("streams text deltas, executes shared tools against SQLite, feeds results back, and keeps session memory", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const { opportunityId } = seedOpportunityData(dbClient.db);

    const capturedRequests: {
      readonly systemPrompt: string;
      readonly toolNames: string[];
      readonly messagesCount: number;
      readonly messages: unknown[];
    }[] = [];

    let callIndex = 0;
    const mockSdk: GroqSdkLike = {
      chat: {
        completions: {
          async create(params) {
            callIndex += 1;
            const msgs = params.messages as readonly { role: string; content: string }[];
            const systemMsg = msgs.find((m) => m.role === "system")?.content ?? "";
            capturedRequests.push({
              systemPrompt: systemMsg,
              toolNames: (params.tools ?? []).map((t) => t.function?.name ?? ""),
              messagesCount: msgs.length,
              messages: [...msgs]
            });

            if (callIndex === 1) {
              return streamChunks([
                makeChunk({ content: "Checking Sales automation candidates" }),
                makeChunk({ content: "..." }),
                makeChunk({
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_01",
                      type: "function",
                      function: {
                        name: "find_automation_candidates",
                        arguments: '{"team":"Sales",'
                      }
                    }
                  ]
                }),
                makeChunk(
                  {
                    tool_calls: [{ index: 0, function: { arguments: '"limit":5}' } }]
                  },
                  "tool_calls"
                )
              ]);
            }

            if (callIndex === 2) {
              return streamChunks([
                makeChunk(
                  {
                    content: `Top candidate is #${opportunityId} "Manual CRM Lead Entry" (1.07 hrs/wk savings, ease 5/5).`
                  },
                  "stop"
                )
              ]);
            }

            // Second HTTP chat turn in the same session
            return streamChunks([
              makeChunk({ content: "It saves 1.07 hrs/wk based on our prior lookup." }, "stop")
            ]);
          }
        }
      }
    };

    const serverRes = await buildServer({
      config: setupConfig(),
      dbClient,
      agentSdkClient: mockSdk
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;

    try {
      const res1 = await app.inject({
        method: "POST",
        url: "/api/v1/agent/chat",
        payload: {
          message: "What should the Sales team automate first?",
          session_id: "sess_sales_1"
        }
      });

      expect(res1.statusCode).toBe(200);
      expect(res1.headers["content-type"]).toContain("text/event-stream");
      expect(res1.headers["x-session-id"]).toBe("sess_sales_1");

      const events1 = parseSseStream(res1.payload);
      expect(events1.map((e) => e.event)).toEqual([
        "text_delta",
        "text_delta",
        "tool_call_started",
        "tool_call_result",
        "text_delta",
        "done"
      ]);

      expect(events1[2]?.data).toMatchObject({
        type: "tool_call_started",
        id: "call_01",
        name: "find_automation_candidates",
        args: { team: "Sales", limit: 5 }
      });
      expect(events1[3]?.data).toMatchObject({
        type: "tool_call_result",
        id: "call_01",
        name: "find_automation_candidates",
        is_error: false
      });
      expect(String(events1[3]?.data.summary)).toContain("Manual CRM Lead Entry");
      expect(events1[5]?.data).toMatchObject({
        type: "done",
        session_id: "sess_sales_1",
        iterations: 2,
        max_iterations_reached: false,
        tool_calls_count: 1
      });

      // Shared schema + analyst system prompt verified
      expect(capturedRequests[0]?.toolNames).toEqual(toOpenAiTools().map((t) => t.function.name));
      expect(capturedRequests[0]?.systemPrompt).toContain("Automation Analyst");
      expect(capturedRequests[0]?.systemPrompt.toLowerCase()).toContain("never invent");

      // Turn 2 received system + user + assistant tool_call + tool result
      expect(capturedRequests[1]?.messagesCount).toBe(4);

      // Second chat turn reuses session memory
      const res2 = await app.inject({
        method: "POST",
        url: "/api/v1/agent/chat",
        payload: {
          message: "How many hours does it save?",
          session_id: "sess_sales_1"
        }
      });
      expect(res2.statusCode).toBe(200);
      // System + 4 stored turns + new user = 6 messages
      expect(capturedRequests[2]?.messagesCount).toBe(6);
    } finally {
      await app.close();
    }
  });

  it("feeds tool errors back to Groq gracefully so the model can recover", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    seedOpportunityData(dbClient.db);

    let step = 0;
    const seenToolMessages: unknown[] = [];

    const mockSdk: GroqSdkLike = {
      chat: {
        completions: {
          async create(params) {
            step += 1;
            const msgs = params.messages as readonly unknown[];
            if (step === 2) {
              seenToolMessages.push(msgs[msgs.length - 1]);
            }
            if (step === 1) {
              return streamChunks([
                makeChunk(
                  {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_bad_id",
                        type: "function",
                        function: {
                          name: "get_opportunity_details",
                          arguments: '{"opportunity_id":99999}'
                        }
                      }
                    ]
                  },
                  "tool_calls"
                )
              ]);
            }

            return streamChunks([
              makeChunk(
                {
                  content:
                    "Opportunity #99999 was not found. Let me know if you want me to list valid opportunities."
                },
                "stop"
              )
            ]);
          }
        }
      }
    };

    const serverRes = await buildServer({
      config: setupConfig(),
      dbClient,
      agentSdkClient: mockSdk
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;

    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/agent/chat",
        payload: { message: "Inspect opportunity 99999" }
      });

      expect(res.statusCode).toBe(200);
      const events = parseSseStream(res.payload);
      expect(events.map((e) => e.event)).toEqual([
        "tool_call_started",
        "tool_call_result",
        "text_delta",
        "done"
      ]);
      expect(events[1]?.data).toMatchObject({
        type: "tool_call_result",
        name: "get_opportunity_details",
        is_error: true
      });
      expect(seenToolMessages[0]).toMatchObject({
        role: "tool",
        tool_call_id: "call_bad_id"
      });
      expect(String((seenToolMessages[0] as { content: string }).content)).toContain(
        '"is_error":true'
      );
      expect(events[3]?.data.max_iterations_reached).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("caps tool-use loop at 6 iterations and returns 400/503 cleanly on pre-stream errors", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);

    let llmCalls = 0;
    const infiniteToolSdk: GroqSdkLike = {
      chat: {
        completions: {
          async create() {
            llmCalls += 1;
            return streamChunks([
              makeChunk(
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: `call_loop_${llmCalls}`,
                      type: "function",
                      function: {
                        name: "list_recent_webhook_events",
                        arguments: '{"limit":5}'
                      }
                    }
                  ]
                },
                "tool_calls"
              )
            ]);
          }
        }
      }
    };

    const serverRes = await buildServer({
      config: setupConfig(),
      dbClient,
      agentSdkClient: infiniteToolSdk
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;

    try {
      const badBody = await app.inject({
        method: "POST",
        url: "/api/v1/agent/chat",
        payload: { message: "   " }
      });
      expect(badBody.statusCode).toBe(400);

      const loopRes = await app.inject({
        method: "POST",
        url: "/api/v1/agent/chat",
        payload: { message: "Keep checking webhooks", session_id: "sess_loop" }
      });
      expect(loopRes.statusCode).toBe(200);
      expect(llmCalls).toBe(6);

      const events = parseSseStream(loopRes.payload);
      const doneEvent = events[events.length - 1];
      expect(doneEvent?.data).toMatchObject({
        type: "done",
        session_id: "sess_loop",
        iterations: 6,
        max_iterations_reached: true,
        stop_reason: "max_iterations",
        tool_calls_count: 6
      });
    } finally {
      await app.close();
    }

    // Missing API key returns 503
    const unconfiguredRes = await buildServer({
      config: setupConfig(),
      dbClient
    });
    expect(unconfiguredRes.ok).toBe(true);
    if (!unconfiguredRes.ok) return;
    try {
      const errRes = await unconfiguredRes.value.inject({
        method: "POST",
        url: "/api/v1/agent/chat",
        payload: { message: "Hello" }
      });
      expect(errRes.statusCode).toBe(503);
      expect(errRes.json()).toMatchObject({ error: { code: "LLM_UNAVAILABLE" } });
    } finally {
      await unconfiguredRes.value.close();
    }
  });

  it("trims session memory on valid user turn boundaries", () => {
    const store = new AgentSessionStore({ maxMessagesPerSession: 4 });
    store.saveMessages("s1", [
      { role: "user", content: "Turn 1" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_roi_report", arguments: "{}" }
          }
        ]
      },
      { role: "tool", tool_call_id: "call_1", content: "{}" },
      { role: "assistant", content: "Answer 1" },
      { role: "user", content: "Turn 2" },
      { role: "assistant", content: "Answer 2" }
    ]);

    const retained = store.getMessages("s1");
    expect(retained).toEqual([
      { role: "user", content: "Turn 2" },
      { role: "assistant", content: "Answer 2" }
    ]);
  });
});
