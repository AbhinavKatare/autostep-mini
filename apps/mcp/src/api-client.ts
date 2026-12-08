import {
  ClusterRoiReportSchema,
  OpportunitiesListResponseSchema,
  OpportunityDetailResponseSchema,
  PortfolioRoiSummarySchema,
  RepoActivitySummaryResponseSchema,
  RepoIssuesResponseSchema,
  RetriageIssueResponseSchema,
  SimilarTasksResponseSchema,
  toolBackendErr,
  TriageRunsResponseSchema,
  WebhookEventsResponseSchema,
  type AutostepToolsBackend,
  type ClusterRoiReport,
  type OpportunitiesListResponse,
  type OpportunityDetail,
  type PortfolioRoiSummary,
  type RepoActivitySummaryResponse,
  type RepoIssuesResponse,
  type RetriageIssueResponse,
  type SimilarTasksResponse,
  type ToolBackendError,
  type ToolBackendErrorKind,
  type TriageRunsResponse,
  type WebhookEventsResponse
} from "@autostep-mini/tools";
import { z } from "zod";
import { err, ok, type Result } from "./result.js";

export type ApiClientErrorKind = ToolBackendErrorKind;
export type ApiClientError = ToolBackendError;
export type AutostepApiClient = AutostepToolsBackend;

export {
  ClusterRoiReportSchema,
  OpportunitiesListResponseSchema,
  OpportunityDetailResponseSchema,
  PortfolioRoiSummarySchema,
  RepoActivitySummaryResponseSchema,
  RepoIssuesResponseSchema,
  RetriageIssueResponseSchema,
  SimilarTasksResponseSchema,
  TriageRunsResponseSchema,
  WebhookEventsResponseSchema,
  type ClusterRoiReport,
  type OpportunitiesListResponse,
  type OpportunityDetail,
  type PortfolioRoiSummary,
  type RepoActivitySummaryResponse,
  type RepoIssuesResponse,
  type RetriageIssueResponse,
  type SimilarTasksResponse,
  type TriageRunsResponse,
  type WebhookEventsResponse
};

const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string()
  })
});

export interface ApiClientOptions {
  readonly baseUrl: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

async function requestJson<T>(
  url: string,
  method: "GET" | "POST",
  schema: z.ZodType<T>,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  body?: unknown
): Promise<Result<T, ApiClientError>> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  let rawText: string;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal
    });
    rawText = await response.text();
  } catch (cause: unknown) {
    clearTimeout(timer);
    if (
      timedOut ||
      (typeof cause === "object" &&
        cause !== null &&
        ((cause as { readonly name?: unknown }).name === "AbortError" ||
          (cause as { readonly name?: unknown }).name === "TimeoutError"))
    ) {
      return err(toolBackendErr("timeout", `API request to ${url} timed out after ${timeoutMs}ms`));
    }
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(toolBackendErr("network", `Failed to reach Autostep API at ${url}: ${detail}`));
  } finally {
    clearTimeout(timer);
  }

  let parsedJson: unknown;
  try {
    parsedJson = rawText.length > 0 ? JSON.parse(rawText) : {};
  } catch {
    if (!response.ok) {
      return err(
        toolBackendErr(
          "http_error",
          `API returned HTTP ${response.status}: ${rawText.slice(0, 200)}`,
          {
            statusCode: response.status
          }
        )
      );
    }
    return err(toolBackendErr("invalid_response", `API returned non-JSON response from ${url}`));
  }

  if (!response.ok) {
    const envelope = ApiErrorEnvelopeSchema.safeParse(parsedJson);
    if (envelope.success) {
      return err(
        toolBackendErr(
          "http_error",
          `${envelope.data.error.code}: ${envelope.data.error.message}`,
          {
            statusCode: response.status,
            apiCode: envelope.data.error.code
          }
        )
      );
    }
    return err(
      toolBackendErr("http_error", `API returned HTTP ${response.status} from ${url}`, {
        statusCode: response.status
      })
    );
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    const details = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
      .join("; ");
    return err(toolBackendErr("invalid_response", `Unexpected API response format: ${details}`));
  }

  return ok(validated.data);
}

function fetchJson<T>(
  url: string,
  schema: z.ZodType<T>,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Result<T, ApiClientError>> {
  return requestJson(url, "GET", schema, timeoutMs, fetchImpl);
}

function postJson<T>(
  url: string,
  body: unknown,
  schema: z.ZodType<T>,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<Result<T, ApiClientError>> {
  return requestJson(url, "POST", schema, timeoutMs, fetchImpl, body);
}

export function createAutostepApiClient(options: ApiClientOptions): AutostepApiClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 15_000;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  return {
    listOpportunities(params) {
      const qs = new URLSearchParams();
      if (params?.team !== undefined) qs.set("team", params.team);
      if (params?.limit !== undefined) qs.set("limit", String(params.limit));
      const query = qs.toString();
      const url = `${baseUrl}/api/v1/opportunities${query ? `?${query}` : ""}`;
      return fetchJson(url, OpportunitiesListResponseSchema, timeoutMs, fetchImpl);
    },

    getOpportunityDetails(opportunityId) {
      return fetchJson(
        `${baseUrl}/api/v1/opportunities/${opportunityId}`,
        OpportunityDetailResponseSchema,
        timeoutMs,
        fetchImpl
      );
    },

    getRoiSummary() {
      return fetchJson(
        `${baseUrl}/api/v1/roi/summary`,
        PortfolioRoiSummarySchema,
        timeoutMs,
        fetchImpl
      );
    },

    getClusterRoi(clusterId) {
      return fetchJson(
        `${baseUrl}/api/v1/roi/clusters/${clusterId}`,
        ClusterRoiReportSchema,
        timeoutMs,
        fetchImpl
      );
    },

    searchSimilarTasks(params) {
      const qs = new URLSearchParams({ query: params.query });
      if (params.limit !== undefined) qs.set("limit", String(params.limit));
      return fetchJson(
        `${baseUrl}/api/v1/activities/similar?${qs.toString()}`,
        SimilarTasksResponseSchema,
        timeoutMs,
        fetchImpl
      );
    },

    listRecentWebhookEvents(params) {
      const qs = new URLSearchParams();
      if (params?.limit !== undefined) qs.set("limit", String(params.limit));
      const query = qs.toString();
      return fetchJson(
        `${baseUrl}/api/v1/webhooks/events${query ? `?${query}` : ""}`,
        WebhookEventsResponseSchema,
        timeoutMs,
        fetchImpl
      );
    },

    listRepoIssues(params) {
      const qs = new URLSearchParams({ repo: params.repo });
      if (params.state !== undefined) qs.set("state", params.state);
      if (params.label !== undefined) qs.set("label", params.label);
      if (params.limit !== undefined) qs.set("limit", String(params.limit));
      return fetchJson(
        `${baseUrl}/api/v1/connectors/github/issues?${qs.toString()}`,
        RepoIssuesResponseSchema,
        timeoutMs,
        fetchImpl
      );
    },

    summarizeRecentActivity(params) {
      const qs = new URLSearchParams({
        repo: params.repo,
        days: String(params.days)
      });
      return fetchJson(
        `${baseUrl}/api/v1/connectors/github/activity-summary?${qs.toString()}`,
        RepoActivitySummaryResponseSchema,
        timeoutMs,
        fetchImpl
      );
    },

    getTriageRuns(params) {
      const qs = new URLSearchParams();
      if (params?.limit !== undefined) qs.set("limit", String(params.limit));
      const query = qs.toString();
      return fetchJson(
        `${baseUrl}/api/v1/automations/triage-runs${query ? `?${query}` : ""}`,
        TriageRunsResponseSchema,
        timeoutMs,
        fetchImpl
      );
    },

    async retriageIssue(params) {
      if (params.confirm !== true) {
        return err(
          toolBackendErr(
            "validation",
            "Confirmation required: pass confirm: true for retriage_issue"
          )
        );
      }
      return postJson(
        `${baseUrl}/api/v1/automations/retriage-issue`,
        {
          repo: params.repo,
          issue_number: params.issue_number,
          confirm: true
        },
        RetriageIssueResponseSchema,
        timeoutMs,
        fetchImpl
      );
    }
  };
}
