import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { createTestDb } from "../db/repositories/__tests__/helpers.js";
import { buildServer } from "../server.js";

function buildMultipartPayload(params: {
  readonly filename: string;
  readonly contentType: string;
  readonly content: string;
  readonly boundary?: string;
}): { readonly payload: Buffer; readonly headers: Record<string, string> } {
  const boundary = params.boundary ?? "----AutostepTestBoundary7MA4YWxkTrZu0gW";
  const body = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${params.filename}"`,
    `Content-Type: ${params.contentType}`,
    "",
    params.content,
    `--${boundary}--`,
    ""
  ].join("\r\n");

  return {
    payload: Buffer.from(body, "utf8"),
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`
    }
  };
}

describe("/api/v1/activities endpoints", () => {
  let dbClient: DatabaseClient;
  let app: FastifyInstance;

  beforeEach(async () => {
    dbClient = createTestDb();
    const cfg = loadConfig({ NODE_ENV: "test" });
    if (!cfg.ok) {
      throw new Error(cfg.error);
    }
    const built = await buildServer({ config: cfg.value, dbClient });
    if (!built.ok) {
      throw built.error;
    }
    app = built.value;
  });

  afterEach(async () => {
    await app.close();
    dbClient.sqlite.close();
  });

  it("imports multipart CSV, trims text, normalizes timestamps, skips duplicates, and reports row errors", async () => {
    const csv = [
      "timestamp,team,person,tool_source,title,description,minutes_spent",
      // Row 1: valid, padded spaces, +02:00 timezone -> normalizes to 2026-09-07T07:30:00.000Z
      '2026-09-07 09:30:00+02:00,  Sales ,  Maya Patel  , Google Sheets ,"  Weekly sales report  ","Cleaned ""EMEA"", North America tabs", 45 ',
      // Row 2: duplicate of Row 1 after timestamp UTC normalization + trimming!
      "2026-09-07T07:30:00.000Z,Sales,Maya Patel,Email,Weekly sales report,Different description still dup hash,60",
      // Row 3: invalid tool_source
      "2026-09-08T10:00:00Z,Sales,Maya Patel,Notion,Notes sync,Invalid source tool,20",
      // Row 4: invalid minutes_spent
      "2026-09-08T11:00:00Z,Engineering,Arjun Mehta,Jira,Fix flaky test,Investigated CI,-10",
      // Row 5: valid Slack row
      "2026-09-09T14:15:00Z,Operations,Elena Volkov,Slack,Chasing approvals on Slack,Pinged dept leads,15"
    ].join("\r\n");

    const upload = buildMultipartPayload({
      filename: "upload.csv",
      contentType: "text/csv",
      content: csv
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/activities/import",
      headers: upload.headers,
      payload: upload.payload
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      inserted: number;
      skipped: number;
      errors: { row: number; reason: string }[];
    };
    expect(body.inserted).toBe(2);
    expect(body.skipped).toBe(1);
    expect(body.errors.length).toBe(2);
    expect(body.errors.map((e) => e.row)).toEqual([3, 4]);

    // Re-uploading the exact same CSV skips the 2 already-stored valid rows
    const secondRes = await app.inject({
      method: "POST",
      url: "/api/v1/activities/import",
      headers: upload.headers,
      payload: upload.payload
    });
    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.json()).toMatchObject({
      inserted: 0,
      skipped: 3
    });

    // Verify trimmed text & normalized ISO timestamp via GET /api/v1/activities
    const listRes = await app.inject({
      method: "GET",
      url: "/api/v1/activities?team=Sales"
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json() as {
      items: Record<string, unknown>[];
      total: number;
    };
    expect(listed.total).toBe(1);
    expect(listed.items[0]).toMatchObject({
      timestamp: "2026-09-07T07:30:00.000Z",
      team: "Sales",
      person: "Maya Patel",
      tool_source: "Google Sheets",
      title: "Weekly sales report",
      description: 'Cleaned "EMEA", North America tabs',
      minutes_spent: 45
    });
  });

  it("imports multipart JSON and supports GET /api/v1/activities pagination and filters", async () => {
    const jsonRows = [
      {
        id: "act_custom_1",
        timestamp: "2026-09-07T09:00:00Z",
        team: "Engineering",
        person: "Arjun Mehta",
        tool_source: "Jira",
        title: "Update status sheet",
        description: "Synced sprint 18 tickets",
        minutes_spent: 30
      },
      {
        id: "act_custom_2",
        timestamp: "2026-09-10T12:00:00Z",
        team: "Finance",
        person: "Priya Nair",
        tool_source: "Email",
        title: "Invoice data entry from PDFs",
        description: "Entered 7 vendor PDFs",
        minutes_spent: 50
      },
      {
        id: "act_custom_3",
        timestamp: "2026-09-15T15:00:00Z",
        team: "Engineering",
        person: "Kira Takahashi",
        tool_source: "Slack",
        title: "Pairing on auth-gateway",
        description: "Reviewed retry backoff",
        minutes_spent: 40
      },
      {
        id: "act_bad",
        timestamp: "not-a-timestamp",
        team: "Engineering",
        person: "Kira Takahashi",
        tool_source: "Slack",
        title: "Bad date",
        description: "Invalid timestamp",
        minutes_spent: 20
      }
    ];

    const upload = buildMultipartPayload({
      filename: "activities.json",
      contentType: "application/json",
      content: JSON.stringify(jsonRows)
    });

    const importRes = await app.inject({
      method: "POST",
      url: "/api/v1/activities/import",
      headers: upload.headers,
      payload: upload.payload
    });
    expect(importRes.statusCode).toBe(200);
    expect(importRes.json()).toEqual({
      inserted: 3,
      skipped: 0,
      errors: [
        {
          row: 4,
          reason: "timestamp: Invalid timestamp; expected parseable date/time string"
        }
      ]
    });

    // Pagination: page 1 with limit 2 (ordered newest timestamp first)
    const page1 = await app.inject({
      method: "GET",
      url: "/api/v1/activities?page=1&limit=2"
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json()).toMatchObject({
      total: 3,
      page: 1,
      limit: 2,
      offset: 0
    });
    expect((page1.json().items as { id: string }[]).map((r) => r.id)).toEqual([
      "act_custom_3",
      "act_custom_2"
    ]);

    // Filter by team + source
    const engSlack = await app.inject({
      method: "GET",
      url: "/api/v1/activities?team=Engineering&source=Slack"
    });
    expect(engSlack.statusCode).toBe(200);
    expect((engSlack.json().items as { id: string }[]).map((r) => r.id)).toEqual(["act_custom_3"]);

    // Filter by date-only window [2026-09-09 .. 2026-09-12]
    const dateFiltered = await app.inject({
      method: "GET",
      url: "/api/v1/activities?from=2026-09-09&to=2026-09-12"
    });
    expect(dateFiltered.statusCode).toBe(200);
    expect((dateFiltered.json().items as { id: string }[]).map((r) => r.id)).toEqual([
      "act_custom_2"
    ]);

    // Invalid non-multipart POST /import returns 400 { error: { code, message } }
    const nonMultipart = await app.inject({
      method: "POST",
      url: "/api/v1/activities/import",
      payload: { foo: "bar" }
    });
    expect(nonMultipart.statusCode).toBe(400);
    expect(nonMultipart.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("loads /data/activity.json via POST /api/v1/activities/load-sample idempotently", async () => {
    const firstLoad = await app.inject({
      method: "POST",
      url: "/api/v1/activities/load-sample"
    });
    expect(firstLoad.statusCode).toBe(200);
    const firstSummary = firstLoad.json() as {
      inserted: number;
      skipped: number;
      errors: unknown[];
    };
    expect(firstSummary.errors).toEqual([]);
    expect(firstSummary.inserted + firstSummary.skipped).toBe(600);
    expect(firstSummary.inserted).toBeGreaterThanOrEqual(590);

    const secondLoad = await app.inject({
      method: "POST",
      url: "/api/v1/activities/load-sample"
    });
    expect(secondLoad.statusCode).toBe(200);
    expect(secondLoad.json()).toEqual({
      inserted: 0,
      skipped: 600,
      errors: []
    });
  });
});
