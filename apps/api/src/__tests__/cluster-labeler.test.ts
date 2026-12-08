import type { ChatCompletion } from "groq-sdk/resources/chat/completions.js";
import { describe, expect, it, vi } from "vitest";
import type { Cluster } from "../db/models.js";
import type { ActivityRow } from "../db/repositories/activities.repo.js";
import type { GroqSdkLike } from "../llm/client.js";
import {
  createGroqClusterLabeler,
  type ClusterLabelingInput
} from "../services/cluster-labeler.js";

function makeMember(idx: number, overrides?: Partial<ActivityRow>): ActivityRow {
  return {
    id: `act_${String(idx).padStart(4, "0")}`,
    timestamp: `2026-09-0${Math.min(9, idx)}T09:00:00.000Z`,
    team: "Sales",
    person: idx % 2 === 0 ? "Maya Patel" : "Liam O'Connor",
    toolSource: idx % 3 === 0 ? "Email" : "Google Sheets",
    title: `Weekly sales report formatting #${idx}`,
    description: `Normalized regional tabs and pivot summary #${idx}`,
    minutesSpent: 60,
    minutesEstimated: false,
    clusterId: 1,
    ...overrides
  };
}

function makeClusterInput(memberCount: number): ClusterLabelingInput {
  const members: ActivityRow[] = [];
  for (let i = 1; i <= memberCount; i++) {
    members.push(makeMember(i));
  }

  const cluster: Cluster = {
    id: 1,
    label: "Pending label",
    summary: "Pending",
    taskCount: memberCount,
    totalMinutes: memberCount * 60,
    weeklyHours: 5.0,
    easeScore: 3,
    rationale: "Pending",
    status: "candidate",
    createdAt: "2026-09-10T00:00:00.000Z",
    analysisRunId: 1
  };

  return {
    cluster,
    representativeActivities: members.slice(0, 5),
    allMemberActivities: members
  };
}

function makeGroqCompletion(content: string): ChatCompletion {
  return {
    id: "chatcmpl_label",
    object: "chat.completion",
    created: 1700000000,
    model: "llama-3.3-70b-test",
    choices: [
      {
        index: 0,
        logprobs: null,
        finish_reason: "stop",
        message: { role: "assistant", content }
      }
    ]
  };
}

describe("createGroqClusterLabeler", () => {
  it("sends up to 8 representative activities + stats, uses configured Groq model, and parses strict JSON", async () => {
    const createMock = vi.fn().mockResolvedValue(
      makeGroqCompletion(
        JSON.stringify({
          label: "Weekly Regional Sales Rollup Formatting",
          summary:
            "Sales reps manually reformat weekly pipeline tabs and pivot tables across Google Sheets and Email.",
          ease_score: 5,
          ease_rationale:
            "Structured spreadsheet columns and predictable weekly schedule make scripted formatting straightforward.",
          suggested_automation:
            "Run a scheduled Google Apps Script or Python job that normalizes columns and emails the summary PDF.",
          risks: ["Broken source column headers", "Regional currency edge cases"]
        })
      )
    );

    const mockSdk: GroqSdkLike = {
      chat: { completions: { create: createMock } }
    };

    const labeler = createGroqClusterLabeler({
      model: "llama-3.3-70b-test",
      sdkClient: mockSdk
    });

    const input = makeClusterInput(12);
    const res = await labeler.labelClusters([input]);

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(createMock).toHaveBeenCalledTimes(1);
    const callArgs = createMock.mock.calls[0]?.[0] as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(callArgs.model).toBe("llama-3.3-70b-test");
    expect(callArgs.messages[0]?.role).toBe("system");
    expect(callArgs.messages[0]?.content).toContain("STRICT JSON ONLY");

    const promptBody = callArgs.messages[1]?.content ?? "";
    expect(promptBody).toContain("Task count: 12");
    expect(promptBody).toContain("Average duration per task: 60 minutes");
    expect(promptBody).toContain("Tools involved: Email, Google Sheets");
    expect(promptBody).toContain("Unique people performing this task: 2");
    // Up to 8 representative activities sent (items 1..8 present, item 9 absent)
    expect(promptBody).toContain("8. [act_0008]");
    expect(promptBody).not.toContain("act_0009");

    const patch = res.value.patches[0];
    const detail = res.value.details[0];
    expect(patch).toMatchObject({
      clusterId: 1,
      label: "Weekly Regional Sales Rollup Formatting",
      easeScore: 5
    });
    expect(patch?.rationale).toContain("Suggested automation:");
    expect(patch?.rationale).toContain("Broken source column headers");
    expect(detail).toMatchObject({
      clusterId: 1,
      usedFallback: false,
      retried: false,
      model: "llama-3.3-70b-test"
    });
  });

  it("retries once when Groq returns malformed JSON or invalid ease_score, then succeeds", async () => {
    const createMock = vi
      .fn()
      .mockResolvedValueOnce(makeGroqCompletion('{"label": "Sales rollup", "ease_score": 9}'))
      .mockResolvedValueOnce(
        makeGroqCompletion(
          JSON.stringify({
            label: "Weekly Sales Sheet Formatting",
            summary: "Reps manually reformat weekly pipeline spreadsheets.",
            ease_score: 4,
            ease_rationale: "Rules are consistent across regional tabs.",
            suggested_automation: "Automated sheet formatter triggered every Monday morning.",
            risks: ["Formula reference drift"]
          })
        )
      );

    const labeler = createGroqClusterLabeler({
      model: "llama-3.3-70b-versatile",
      sdkClient: { chat: { completions: { create: createMock } } }
    });

    const res = await labeler.labelClusters([makeClusterInput(4)]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(createMock).toHaveBeenCalledTimes(2);
    const retryMessages = (
      createMock.mock.calls[1]?.[0] as {
        messages: { role: string; content: string }[];
      }
    ).messages;
    expect(retryMessages.length).toBe(4);
    expect(retryMessages[2]?.role).toBe("assistant");
    expect(retryMessages[3]?.content).toContain("Validation error:");

    expect(res.value.patches[0]?.label).toBe("Weekly Sales Sheet Formatting");
    expect(res.value.patches[0]?.easeScore).toBe(4);
    expect(res.value.details[0]).toMatchObject({
      usedFallback: false,
      retried: true
    });
  });

  it("falls back gracefully if retry still fails, if SDK throws, or if API key is missing", async () => {
    const badTwiceMock = vi.fn().mockResolvedValue(makeGroqCompletion("not valid json at all"));

    const labelerBad = createGroqClusterLabeler({
      model: "llama-3.3-70b-versatile",
      sdkClient: { chat: { completions: { create: badTwiceMock } } }
    });

    const badRes = await labelerBad.labelClusters([makeClusterInput(3)]);
    expect(badRes.ok).toBe(true);
    if (badRes.ok) {
      expect(badTwiceMock).toHaveBeenCalledTimes(2);
      expect(badRes.value.details[0]).toMatchObject({
        usedFallback: true
      });
      expect(badRes.value.patches[0]?.easeScore).toBe(3);
      expect(badRes.value.patches[0]?.label).toBe("Weekly sales report formatting #1");
    }

    const throwingSdk: GroqSdkLike = {
      chat: {
        completions: {
          create: vi.fn().mockRejectedValue(new Error("Groq 400 bad request"))
        }
      }
    };
    const labelerThrow = createGroqClusterLabeler({
      model: "llama-3.3-70b-versatile",
      sdkClient: throwingSdk
    });
    const throwRes = await labelerThrow.labelClusters([makeClusterInput(3)]);
    expect(throwRes.ok).toBe(true);
    if (throwRes.ok) {
      expect(throwRes.value.details[0]?.usedFallback).toBe(true);
    }

    const labelerNoKey = createGroqClusterLabeler({
      model: "llama-3.3-70b-versatile"
    });
    const noKeyRes = await labelerNoKey.labelClusters([makeClusterInput(3)]);
    expect(noKeyRes.ok).toBe(true);
    if (noKeyRes.ok) {
      expect(noKeyRes.value.details[0]?.usedFallback).toBe(true);
    }
  });
});
