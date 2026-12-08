import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getApiBaseUrl } from "@/lib/api/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RequestBodySchema = z
  .object({
    duplicate: z.boolean().optional()
  })
  .optional();

const SAMPLE_COMPANIES = [
  "Acme Corp",
  "Northwind Systems",
  "Beacon Analytics",
  "Vanguard Logistics"
] as const;

async function readSecretFromDotenvFile(filePath: string): Promise<string | undefined> {
  try {
    const content = await readFile(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      if (key !== "WEBHOOK_SECRET") continue;
      const value = line
        .slice(eqIdx + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
      if (value.length > 0) {
        return value;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function resolveWebhookSecret(): Promise<string | undefined> {
  const fromEnv = process.env["WEBHOOK_SECRET"]?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }

  const candidatePaths = [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../../.env")];
  for (const path of candidatePaths) {
    const found = await readSecretFromDotenvFile(path);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

export async function POST(request: Request): Promise<NextResponse> {
  // Demo-only route: never expose signed webhook triggering in a deployed environment.
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Not found" } },
      { status: 404 }
    );
  }

  let rawJson: unknown = undefined;
  try {
    const text = await request.text();
    if (text.trim().length > 0) {
      rawJson = JSON.parse(text);
    }
  } catch {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid JSON request body" } },
      { status: 400 }
    );
  }

  const parsed = RequestBodySchema.safeParse(rawJson);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "VALIDATION_ERROR", message: "Invalid request parameters" } },
      { status: 400 }
    );
  }

  const secret = await resolveWebhookSecret();
  if (secret === undefined) {
    return NextResponse.json(
      {
        error: {
          code: "CONFIG_ERROR",
          message: "WEBHOOK_SECRET is not configured on the server (.env)"
        }
      },
      { status: 503 }
    );
  }

  const uniqueSuffix = parsed.data?.duplicate
    ? "demo"
    : String(Math.floor(Date.now() / 1000)).slice(-6);
  const company =
    SAMPLE_COMPANIES[Math.floor(Math.random() * SAMPLE_COMPANIES.length)] ?? "Acme Corp";

  const sampleLead = {
    name: parsed.data?.duplicate ? "Alex Rivera" : `Alex Rivera ${uniqueSuffix}`,
    email: parsed.data?.duplicate
      ? "alex.rivera.demo@acmecorp.com"
      : `alex.rivera.${uniqueSuffix}@acmecorp.com`,
    company,
    phone: "+1-415-555-0192",
    source: "webform_demo",
    notes: "Triggered live from Autostep /activity console"
  };

  const rawBody = JSON.stringify(sampleLead);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signatureHex = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");

  const internalApiUrl = process.env["API_INTERNAL_URL"]?.trim().replace(/\/+$/, "");
  const apiBaseUrl = internalApiUrl && internalApiUrl.length > 0 ? internalApiUrl : getApiBaseUrl();
  const targetUrl = `${apiBaseUrl}/api/v1/webhooks/generic`;

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Timestamp": timestamp,
        "X-Signature": `sha256=${signatureHex}`
      },
      body: rawBody,
      cache: "no-store"
    });
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return NextResponse.json(
      {
        error: {
          code: "UPSTREAM_ERROR",
          message: `Failed reaching Autostep API at ${targetUrl}: ${detail}`
        }
      },
      { status: 502 }
    );
  }

  const upstreamText = await upstream.text();
  let upstreamJson: unknown = {};
  try {
    upstreamJson = upstreamText.length > 0 ? JSON.parse(upstreamText) : {};
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "UPSTREAM_ERROR",
          message: `Unexpected non-JSON response from API (${upstream.status})`
        }
      },
      { status: 502 }
    );
  }

  if (!upstream.ok) {
    return NextResponse.json(upstreamJson, { status: upstream.status });
  }

  const acceptedPayload = upstreamJson as {
    readonly accepted: boolean;
    readonly event_id: number;
    readonly source: string;
    readonly signature_valid: boolean;
  };

  return NextResponse.json(
    {
      ...acceptedPayload,
      sample_lead: {
        name: sampleLead.name,
        email: sampleLead.email,
        company: sampleLead.company,
        source: sampleLead.source
      }
    },
    { status: 200 }
  );
}
