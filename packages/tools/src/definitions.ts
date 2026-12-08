import { z } from "zod";
import {
  zodShapeToAnthropicInputSchema,
  zodShapeToOpenAiParameters,
  type AnthropicToolDefinition,
  type AnthropicToolInputSchema,
  type OpenAiToolDefinition
} from "./json-schema.js";

export const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const EXPLICIT_WRITE_TOOL_NAME = "retriage_issue" as const;

export const TOOL_NAMES = [
  "find_automation_candidates",
  "get_opportunity_details",
  "estimate_savings",
  "get_roi_report",
  "search_similar_tasks",
  "list_recent_webhook_events",
  "list_repo_issues",
  "summarize_recent_activity",
  "get_triage_runs",
  EXPLICIT_WRITE_TOOL_NAME
] as const;

export type AutostepToolName = (typeof TOOL_NAMES)[number];

export interface SharedToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface SharedToolDefinition<
  TName extends AutostepToolName = AutostepToolName,
  TShape extends z.ZodRawShape = z.ZodRawShape
> {
  readonly name: TName;
  readonly title: string;
  readonly description: string;
  readonly inputShape: TShape;
  readonly inputSchema: z.ZodObject<TShape, "strict">;
  readonly anthropicInputSchema: AnthropicToolInputSchema;
  readonly annotations: SharedToolAnnotations;
}

function defineReadOnlyTool<
  TName extends Exclude<AutostepToolName, typeof EXPLICIT_WRITE_TOOL_NAME>,
  TShape extends z.ZodRawShape
>(spec: {
  readonly name: TName;
  readonly title: string;
  readonly description: string;
  readonly inputShape: TShape;
  readonly openWorldHint?: boolean;
}): SharedToolDefinition<TName, TShape> {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputShape: spec.inputShape,
    inputSchema: z.object(spec.inputShape).strict(),
    anthropicInputSchema: zodShapeToAnthropicInputSchema(spec.inputShape),
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      ...(spec.openWorldHint !== undefined ? { openWorldHint: spec.openWorldHint } : {})
    }
  };
}

function defineExplicitWriteTool<TShape extends z.ZodRawShape>(spec: {
  readonly name: typeof EXPLICIT_WRITE_TOOL_NAME;
  readonly title: string;
  readonly description: string;
  readonly inputShape: TShape;
}): SharedToolDefinition<typeof EXPLICIT_WRITE_TOOL_NAME, TShape> {
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputShape: spec.inputShape,
    inputSchema: z.object(spec.inputShape).strict(),
    anthropicInputSchema: zodShapeToAnthropicInputSchema(spec.inputShape),
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true
    }
  };
}

export const findAutomationCandidatesTool = defineReadOnlyTool({
  name: "find_automation_candidates",
  title: "Find Automation Candidates",
  description:
    "Discover ranked repetitive workflow candidates for automation, optionally filtered by team (e.g. Sales, Finance, Operations, People, Engineering, Marketing) and limited to top N results. Returns score, weekly hours wasted, ease score (1-5), and estimated weekly savings.",
  inputShape: {
    team: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Optional team filter such as Sales, Finance, Operations, People, Engineering, or Marketing."
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe("Maximum number of ranked candidates to return (1-50, default 10).")
  }
});

export const getOpportunityDetailsTool = defineReadOnlyTool({
  name: "get_opportunity_details",
  title: "Get Opportunity Details",
  description:
    "Inspect full details for a single automation opportunity by opportunity_id, including cluster summary, ease rationale, score breakdown, and up to 8 representative work-activity examples.",
  inputShape: {
    opportunity_id: z
      .number()
      .int()
      .positive()
      .describe("Numeric ID of the automation opportunity to inspect.")
  }
});

export const estimateSavingsTool = defineReadOnlyTool({
  name: "estimate_savings",
  title: "Estimate Savings",
  description:
    "Run a what-if time and dollar savings calculation for an automation opportunity using optional custom hourly_rate (USD) and automation efficiency (0 < efficiency <= 1). Defaults to the server's configured hourly rate and efficiency.",
  inputShape: {
    opportunity_id: z
      .number()
      .int()
      .positive()
      .describe("Numeric ID of the opportunity to estimate savings for."),
    hourly_rate: z
      .number()
      .positive()
      .optional()
      .describe(
        "Optional fully-loaded hourly labor rate in USD (defaults to server ROI config, typically $75/hr)."
      ),
    efficiency: z
      .number()
      .gt(0)
      .lte(1)
      .optional()
      .describe(
        "Optional fraction of manual effort eliminated by automation in (0, 1], e.g. 0.8 for 80%."
      )
  }
});

export const getRoiReportTool = defineReadOnlyTool({
  name: "get_roi_report",
  title: "Get ROI Report",
  description:
    "Retrieve measured automation ROI metrics (runs_per_week, hours_saved, success_rate, avg_processing_time_ms, annualized_savings, roi, confidence, and data_source provenance). Pass cluster_id for a single cluster or omit for portfolio summary.",
  inputShape: {
    cluster_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Optional cluster ID for cluster-level before/after weekly time-series; omit for portfolio summary."
      )
  }
});

export const searchSimilarTasksTool = defineReadOnlyTool({
  name: "search_similar_tasks",
  title: "Search Similar Tasks",
  description:
    "Semantic cosine-similarity search across embedded work activities. Use this to find tasks matching a natural-language workflow description (e.g. 'copying leads from webform into CRM').",
  inputShape: {
    query: z
      .string()
      .trim()
      .min(1)
      .describe("Natural-language description of the work task to search for."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(25)
      .default(5)
      .describe("Maximum number of similar activities to return (1-25, default 5).")
  }
});

export const listRecentWebhookEventsTool = defineReadOnlyTool({
  name: "list_recent_webhook_events",
  title: "List Recent Webhook Events",
  description:
    "Inspect recent incoming webhook events (valid and rejected/flagged) and their automation dispatch results.",
  inputShape: {
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10)
      .describe("Maximum number of recent webhook events to return (1-100, default 10).")
  }
});

export const listRepoIssuesTool = defineReadOnlyTool({
  name: "list_repo_issues",
  title: "List Repository Issues",
  openWorldHint: true,
  description:
    "Read-only live lookup of GitHub issues (excluding pull requests) for a repository in owner/repo format, optionally filtered by state (open, closed, all), label, and limit (1-100).",
  inputShape: {
    repo: z
      .string()
      .trim()
      .regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format')
      .describe('GitHub repository in "owner/repo" format, e.g. "octocat/Hello-World".'),
    state: z
      .enum(["open", "closed", "all"])
      .default("open")
      .describe('Issue state filter: "open", "closed", or "all" (default "open").'),
    label: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('Optional label name to filter issues by (e.g. "bug" or "documentation").'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .describe("Maximum number of issues to return (1-100, default 20).")
  }
});

export const summarizeRecentActivityTool = defineReadOnlyTool({
  name: "summarize_recent_activity",
  title: "Summarize Recent Activity",
  openWorldHint: true,
  description:
    "Read-only live summary of recent GitHub activity (issues, pull requests, commits, estimated active minutes, top contributors, top labels, highlights, and synced SQLite cluster context) over the last N days for an owner/repo repository.",
  inputShape: {
    repo: z
      .string()
      .trim()
      .regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format')
      .describe('GitHub repository in "owner/repo" format, e.g. "octocat/Hello-World".'),
    days: z
      .number()
      .int()
      .min(1)
      .max(90)
      .describe("Number of days to look back for recent repository activity (1-90).")
  }
});

export const getTriageRunsTool = defineReadOnlyTool({
  name: "get_triage_runs",
  title: "Get Triage Runs",
  description:
    "Read-only lookup of recent GitHub issue auto-triage automation runs, returning classification category/priority, applied labels, comment & Slack notification flags, duration, minutes saved, and any error details.",
  inputShape: {
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .describe("Maximum number of recent triage runs to return (1-100, default 20).")
  }
});

export const retriageIssueTool = defineExplicitWriteTool({
  name: EXPLICIT_WRITE_TOOL_NAME,
  title: "Re-triage GitHub Issue",
  description:
    "Re-classify an existing GitHub issue using Groq, apply matching repository labels, post a short triage summary comment, notify Slack if configured, and log an automation run. Mutates external state (unless DRY_RUN=true) and REQUIRES confirm: true.",
  inputShape: {
    repo: z
      .string()
      .trim()
      .regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format')
      .describe('GitHub repository in "owner/repo" format, e.g. "owner/repo".'),
    issue_number: z
      .number()
      .int()
      .positive()
      .describe("Positive GitHub issue number to re-triage."),
    confirm: z
      .literal(true)
      .describe("Safety confirmation flag required to perform GitHub writes; must be true.")
  }
});

export const SHARED_TOOLS = [
  findAutomationCandidatesTool,
  getOpportunityDetailsTool,
  estimateSavingsTool,
  getRoiReportTool,
  searchSimilarTasksTool,
  listRecentWebhookEventsTool,
  listRepoIssuesTool,
  summarizeRecentActivityTool,
  getTriageRunsTool,
  retriageIssueTool
] as const;

export const SHARED_READ_ONLY_TOOLS = SHARED_TOOLS.filter((tool) => tool.annotations.readOnlyHint);

export const SHARED_TOOL_BY_NAME: Readonly<Record<AutostepToolName, SharedToolDefinition>> = {
  find_automation_candidates: findAutomationCandidatesTool,
  get_opportunity_details: getOpportunityDetailsTool,
  estimate_savings: estimateSavingsTool,
  get_roi_report: getRoiReportTool,
  search_similar_tasks: searchSimilarTasksTool,
  list_recent_webhook_events: listRecentWebhookEventsTool,
  list_repo_issues: listRepoIssuesTool,
  summarize_recent_activity: summarizeRecentActivityTool,
  get_triage_runs: getTriageRunsTool,
  retriage_issue: retriageIssueTool
};

export function isAutostepToolName(name: string): name is AutostepToolName {
  return Object.prototype.hasOwnProperty.call(SHARED_TOOL_BY_NAME, name);
}

export function isReadOnlyTool(name: string): boolean {
  if (!isAutostepToolName(name)) {
    return false;
  }
  return SHARED_TOOL_BY_NAME[name].annotations.readOnlyHint;
}

export interface ToolExportOptions {
  readonly includeWriteTools?: boolean;
}

export function toAnthropicTools(options?: ToolExportOptions): AnthropicToolDefinition[] {
  const list = options?.includeWriteTools ? SHARED_TOOLS : SHARED_READ_ONLY_TOOLS;
  return list.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.anthropicInputSchema
  }));
}

export function toOpenAiTools(options?: ToolExportOptions): OpenAiToolDefinition[] {
  const list = options?.includeWriteTools ? SHARED_TOOLS : SHARED_READ_ONLY_TOOLS;
  return list.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: zodShapeToOpenAiParameters(tool.inputShape)
    }
  }));
}
