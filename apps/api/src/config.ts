import { resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { err, ok, type Result } from "./result.js";
import {
  DEFAULT_EASE_WEIGHTS,
  type EaseWeights,
  type ScoringWeightsConfig
} from "./services/opportunity-scoring.js";

loadDotenv({ path: resolve(import.meta.dirname, "../../../.env") });

export const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const RawConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  WEB_ORIGIN: z.string().min(1).default("http://localhost:3000,http://127.0.0.1:3000"),
  DATABASE_PATH: z.string().min(1).default("data/autostep.db"),
  ML_SERVICE_URL: z.string().url().default("http://127.0.0.1:8000"),
  ML_TIMEOUT_MS: z.coerce.number().int().min(100).max(300_000).default(30_000),
  ML_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(2),
  GROQ_API_KEY: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(1).optional()
  ),
  GROQ_MODEL: z.string().min(1).default("llama-3.3-70b-versatile"),
  LLM_CACHE_DIR: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(1).optional()
  ),
  WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(1).optional()
  ),
  SLACK_WEBHOOK_URL: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().url().optional()
  ),
  GITHUB_TOKEN: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(1).optional()
  ),
  GITHUB_REPOS: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().optional()
  ),
  GITHUB_WEBHOOK_SECRET: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(1).optional()
  ),
  DRY_RUN: z.preprocess((val) => {
    if (typeof val === "boolean") return val;
    if (typeof val === "string") {
      const normalized = val.trim().toLowerCase();
      if (
        normalized === "" ||
        normalized === "false" ||
        normalized === "0" ||
        normalized === "no"
      ) {
        return false;
      }
      if (normalized === "true" || normalized === "1" || normalized === "yes") {
        return true;
      }
    }
    return val;
  }, z.boolean().default(false)),
  GITHUB_TRIAGE_MINUTES_SAVED: z.coerce.number().positive().finite().default(3),
  DEMO_RECORDED_FALLBACK: z.preprocess((val) => {
    if (typeof val === "boolean") return val;
    if (typeof val === "string") {
      const normalized = val.trim().toLowerCase();
      if (normalized === "" || normalized === "false" || normalized === "0" || normalized === "no") {
        return false;
      }
      if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
    }
    return val;
  }, z.boolean().default(true)),
  DEMO_CACHE_DIR: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().min(1).optional()
  ),
  AUTOMATION_EFFICIENCY: z.coerce.number().gt(0).lte(1).default(0.8),
  SCORING_FREQUENCY_SCALE: z.coerce.number().positive().default(10),
  SCORING_AVG_MINUTES_SCALE: z.coerce.number().positive().default(90),
  SCORING_EASE_WEIGHTS: z.string().trim().min(1).optional(),
  ROI_HOURLY_RATE: z.coerce.number().positive().finite().default(75),
  ROI_BUILD_HOURS: z.coerce.number().positive().finite().default(8)
});

export interface RoiConfig {
  readonly hourlyRate: number;
  readonly buildHours: number;
}

export interface AppConfig {
  readonly nodeEnv: "development" | "test" | "production";
  readonly logLevel: LogLevel;
  readonly apiPort: number;
  readonly webOrigins: readonly string[];
  readonly databasePath: string;
  readonly mlServiceUrl: string;
  readonly mlTimeoutMs: number;
  readonly mlMaxRetries: number;
  readonly groqApiKey?: string;
  readonly groqModel: string;
  readonly llmCacheDir?: string;
  readonly webhookSecret?: string;
  readonly slackWebhookUrl?: string;
  readonly githubToken?: string;
  readonly githubRepos: readonly string[];
  readonly githubWebhookSecret?: string;
  readonly dryRun?: boolean;
  readonly githubTriageMinutesSaved?: number;
  readonly demoRecordedFallback: boolean;
  readonly demoCacheDir: string;
  readonly scoring: ScoringWeightsConfig;
  readonly roi: RoiConfig;
}

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function parseGitHubRepos(raw?: string): Result<string[], string> {
  if (raw === undefined || raw.trim() === "") {
    return ok([]);
  }

  const parts = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const repo of parts) {
    if (!GITHUB_REPO_PATTERN.test(repo)) {
      return err(`Invalid GITHUB_REPOS entry "${repo}": expected "owner/repo" format`);
    }
    if (!seen.has(repo)) {
      seen.add(repo);
      unique.push(repo);
    }
  }

  return ok(unique);
}

const EaseWeightsArraySchema = z.array(z.number().nonnegative().finite()).length(5);

function parseEaseWeights(raw?: string): Result<EaseWeights, string> {
  if (raw === undefined) {
    return ok(DEFAULT_EASE_WEIGHTS);
  }

  let candidate: unknown;
  if (raw.startsWith("[")) {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return err("SCORING_EASE_WEIGHTS must be valid JSON array or 5 comma-separated numbers");
    }
  } else {
    candidate = raw.split(",").map((part) => Number(part.trim()));
  }

  const parsed = EaseWeightsArraySchema.safeParse(candidate);
  if (!parsed.success) {
    return err("SCORING_EASE_WEIGHTS must contain exactly 5 non-negative numbers for ease 1..5");
  }

  const [w1, w2, w3, w4, w5] = parsed.data;
  return ok({
    1: w1 ?? DEFAULT_EASE_WEIGHTS[1],
    2: w2 ?? DEFAULT_EASE_WEIGHTS[2],
    3: w3 ?? DEFAULT_EASE_WEIGHTS[3],
    4: w4 ?? DEFAULT_EASE_WEIGHTS[4],
    5: w5 ?? DEFAULT_EASE_WEIGHTS[5]
  });
}

function parseOrigins(rawOrigins: string): readonly string[] {
  return rawOrigins
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): Result<AppConfig, string> {
  const parsed = RawConfigSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    return err(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  const defaultLogLevel: LogLevel = data.NODE_ENV === "test" ? "silent" : "info";
  const webOrigins = parseOrigins(data.WEB_ORIGIN);
  if (webOrigins.length === 0) {
    return err("Invalid environment configuration: WEB_ORIGIN must contain at least one origin");
  }

  const easeWeightsRes = parseEaseWeights(data.SCORING_EASE_WEIGHTS);
  if (!easeWeightsRes.ok) {
    return err(`Invalid environment configuration: ${easeWeightsRes.error}`);
  }

  const githubReposRes = parseGitHubRepos(data.GITHUB_REPOS);
  if (!githubReposRes.ok) {
    return err(`Invalid environment configuration: ${githubReposRes.error}`);
  }

  return ok({
    nodeEnv: data.NODE_ENV,
    logLevel: data.LOG_LEVEL ?? defaultLogLevel,
    apiPort: data.API_PORT,
    webOrigins,
    databasePath: data.DATABASE_PATH,
    mlServiceUrl: data.ML_SERVICE_URL.replace(/\/+$/, ""),
    mlTimeoutMs: data.ML_TIMEOUT_MS,
    mlMaxRetries: data.ML_MAX_RETRIES,
    groqModel: data.GROQ_MODEL,
    githubRepos: githubReposRes.value,
    dryRun: data.DRY_RUN,
    githubTriageMinutesSaved: data.GITHUB_TRIAGE_MINUTES_SAVED,
    demoRecordedFallback: data.DEMO_RECORDED_FALLBACK,
    demoCacheDir: data.DEMO_CACHE_DIR ?? "data/demo-cache",
    scoring: {
      automationEfficiency: data.AUTOMATION_EFFICIENCY,
      easeWeights: easeWeightsRes.value,
      frequencyScale: data.SCORING_FREQUENCY_SCALE,
      avgMinutesScale: data.SCORING_AVG_MINUTES_SCALE
    },
    roi: {
      hourlyRate: data.ROI_HOURLY_RATE,
      buildHours: data.ROI_BUILD_HOURS
    },
    ...(data.GROQ_API_KEY !== undefined ? { groqApiKey: data.GROQ_API_KEY } : {}),
    ...(data.LLM_CACHE_DIR !== undefined ? { llmCacheDir: data.LLM_CACHE_DIR } : {}),
    ...(data.WEBHOOK_SECRET !== undefined ? { webhookSecret: data.WEBHOOK_SECRET } : {}),
    ...(data.SLACK_WEBHOOK_URL !== undefined ? { slackWebhookUrl: data.SLACK_WEBHOOK_URL } : {}),
    ...(data.GITHUB_TOKEN !== undefined ? { githubToken: data.GITHUB_TOKEN } : {}),
    ...(data.GITHUB_WEBHOOK_SECRET !== undefined
      ? { githubWebhookSecret: data.GITHUB_WEBHOOK_SECRET }
      : {})
  });
}
