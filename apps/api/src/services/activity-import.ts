import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { TOOL_SOURCES, type NewActivity } from "../db/models.js";
import { REPO_ROOT } from "../db/paths.js";
import {
  importActivitiesTransactional,
  type DedupKeyInput
} from "../db/repositories/activities.repo.js";
import type { RepoError } from "../db/repositories/errors.js";
import { createAppError, repoErrorToAppError, type AppError } from "../errors.js";
import { err, ok, type Result } from "../result.js";
import { CSV_COLUMN_MISMATCH_KEY, parseCsvRecords } from "./csv-parser.js";

export interface ImportRowError {
  readonly row: number;
  readonly reason: string;
}

export interface ImportSummary {
  readonly inserted: number;
  readonly skipped: number;
  readonly errors: readonly ImportRowError[];
}

export function computeActivityDedupHash(input: DedupKeyInput): string {
  return createHash("sha256")
    .update(`${input.timestamp}\0${input.person}\0${input.title}`, "utf8")
    .digest("hex");
}

const NormalizedTimestampSchema = z
  .string()
  .trim()
  .min(1, "timestamp is required")
  .refine((val) => !Number.isNaN(Date.parse(val)), {
    message: "Invalid timestamp; expected parseable date/time string"
  })
  .transform((val) => new Date(val).toISOString());

const PositiveMinutesSchema = z.union([z.number(), z.string()]).transform((val, ctx) => {
  if (typeof val === "number") {
    if (!Number.isFinite(val) || !Number.isInteger(val) || val <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "minutes_spent must be a positive integer"
      });
      return z.NEVER;
    }
    return val;
  }

  const trimmed = val.trim();
  if (!/^\d+$/.test(trimmed)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "minutes_spent must be a positive integer"
    });
    return z.NEVER;
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "minutes_spent must be a positive integer"
    });
    return z.NEVER;
  }
  return parsed;
});

const ActivityUploadRowObjectSchema = z.object({
  id: z.string().trim().optional(),
  timestamp: NormalizedTimestampSchema,
  team: z.string().trim().min(1, "team is required"),
  person: z.string().trim().min(1, "person is required"),
  tool_source: z.string().trim().pipe(z.enum(TOOL_SOURCES)),
  title: z.string().trim().min(1, "title is required"),
  description: z.string().trim().min(1, "description is required"),
  minutes_spent: PositiveMinutesSchema
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeIncomingRowShape(raw: Record<string, unknown>): Record<string, unknown> {
  return {
    ...raw,
    tool_source: raw["tool_source"] ?? raw["toolSource"],
    minutes_spent: raw["minutes_spent"] ?? raw["minutesSpent"]
  };
}

export function validateActivityRow(raw: unknown): Result<NewActivity, string> {
  if (!isPlainRecord(raw)) {
    return err("Row must be a JSON object or CSV record");
  }

  const csvMismatch = raw[CSV_COLUMN_MISMATCH_KEY];
  if (typeof csvMismatch === "string") {
    return err(csvMismatch);
  }

  const normalizedInput = normalizeIncomingRowShape(raw);
  const parsed = ActivityUploadRowObjectSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    const reason = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "row"}: ${issue.message}`)
      .join("; ");
    return err(reason);
  }

  const data = parsed.data;
  const dedupHash = computeActivityDedupHash({
    timestamp: data.timestamp,
    person: data.person,
    title: data.title
  });
  const id =
    data.id !== undefined && data.id.length > 0 ? data.id : `act_${dedupHash.slice(0, 12)}`;

  return ok({
    id,
    timestamp: data.timestamp,
    team: data.team,
    person: data.person,
    toolSource: data.tool_source,
    title: data.title,
    description: data.description,
    minutesSpent: data.minutes_spent
  });
}

export interface UploadFormatHint {
  readonly filename?: string;
  readonly mimeType?: string;
}

type UploadFormat = "json" | "csv";

function detectUploadFormat(content: string, hint?: UploadFormatHint): UploadFormat {
  const lowerName = hint?.filename?.toLowerCase() ?? "";
  if (lowerName.endsWith(".json")) return "json";
  if (lowerName.endsWith(".csv")) return "csv";

  const lowerMime = hint?.mimeType?.toLowerCase() ?? "";
  if (lowerMime.includes("json")) return "json";
  if (lowerMime.includes("csv")) return "csv";

  const trimmed = content.trimStart();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    return "json";
  }
  return "csv";
}

function parseJsonPayload(content: string): Result<unknown[], string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(`Malformed JSON upload: ${detail}`);
  }

  if (Array.isArray(parsed)) {
    return ok(parsed);
  }

  if (isPlainRecord(parsed) && Array.isArray(parsed["activities"])) {
    return ok(parsed["activities"]);
  }

  return err("JSON upload must be an array of activity objects (or { activities: [...] })");
}

export function parseUploadedActivities(
  content: string,
  hint?: UploadFormatHint
): Result<unknown[], string> {
  if (content.trim().length === 0) {
    return err("Uploaded file is empty");
  }

  const format = detectUploadFormat(content, hint);
  return format === "json" ? parseJsonPayload(content) : parseCsvRecords(content);
}

export function importActivityRecords(
  db: Db,
  rawRows: readonly unknown[]
): Result<ImportSummary, RepoError> {
  const validCandidates: NewActivity[] = [];
  const errors: ImportRowError[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const validated = validateActivityRow(rawRows[i]);
    if (!validated.ok) {
      errors.push({ row: i + 1, reason: validated.error });
      continue;
    }
    validCandidates.push(validated.value);
  }

  const txResult = importActivitiesTransactional(db, validCandidates, computeActivityDedupHash);
  if (!txResult.ok) {
    return txResult;
  }

  return ok({
    inserted: txResult.value.inserted,
    skipped: txResult.value.skipped,
    errors
  });
}

export const DEFAULT_SAMPLE_ACTIVITY_PATH = resolve(REPO_ROOT, "data/activity.json");

export async function loadSampleActivitiesFromFile(
  db: Db,
  samplePath: string = DEFAULT_SAMPLE_ACTIVITY_PATH
): Promise<Result<ImportSummary, AppError>> {
  let rawContent: string;
  try {
    rawContent = await readFile(samplePath, "utf8");
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(
      createAppError(404, "NOT_FOUND", `Sample activity file not found at ${samplePath}: ${detail}`)
    );
  }

  const parsedRows = parseJsonPayload(rawContent);
  if (!parsedRows.ok) {
    return err(createAppError(400, "VALIDATION_ERROR", parsedRows.error));
  }

  const importRes = importActivityRecords(db, parsedRows.value);
  if (!importRes.ok) {
    return err(repoErrorToAppError(importRes.error));
  }

  return ok(importRes.value);
}
