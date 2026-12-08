import { type z } from "zod";
import {
  ActivitiesPageSchema,
  AnalysisRunSchema,
  AnalysisRunsListSchema,
  ApiErrorEnvelopeSchema,
  AutomationRunsListSchema,
  AutomationsListSchema,
  ClusterRoiReportSchema,
  DataQualitySummarySchema,
  DeployAutomationResponseSchema,
  GitHubConnectorStatusSchema,
  GitHubSyncResponseSchema,
  HealthResponseSchema,
  ImportSummarySchema,
  LeadsListSchema,
  OpportunitiesListResponseSchema,
  OpportunityDetailResponseSchema,
  PortfolioRoiSummarySchema,
  SendTestWebhookResponseSchema,
  SettingsStatusSchema,
  SimulateAfterDataResponseSchema,
  SlackTestResponseSchema,
  WebhookEventsResponseSchema,
  type ActivitiesPage,
  type AnalysisRun,
  type AnalysisRunsList,
  type AutomationRunItem,
  type AutomationRecord,
  type ClusterRoiReport,
  type DataQualitySummary,
  type DeployAutomationResponse,
  type GitHubConnectorStatus,
  type GitHubSyncResponse,
  type HealthResponse,
  type ImportSummary,
  type LeadItem,
  type OpportunitiesListResponse,
  type OpportunityDetail,
  type PortfolioRoiSummary,
  type SendTestWebhookResponse,
  type SettingsStatus,
  type SimulateAfterDataResponse,
  type SlackTestResponse,
  type WebhookEventsResponse
} from "./schemas";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:4000";

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, "");
  }
  // Default to same-origin (/api/v1/*) in the browser so Next.js rewrites proxy
  // requests to Fastify without cross-origin or browser shield blocks.
  if (typeof window !== "undefined") {
    return "";
  }
  const internal = process.env.API_INTERNAL_URL?.trim();
  if (internal && internal.length > 0) {
    return internal.replace(/\/+$/, "");
  }
  return DEFAULT_API_BASE_URL;
}

export class AutostepApiError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly isNetworkError: boolean;

  constructor(params: {
    readonly message: string;
    readonly code: string;
    readonly statusCode: number;
    readonly isNetworkError?: boolean;
  }) {
    super(params.message);
    this.name = "AutostepApiError";
    this.code = params.code;
    this.statusCode = params.statusCode;
    this.isNetworkError = params.isNetworkError ?? false;
  }
}

export async function apiFetch<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit
): Promise<T> {
  const url = `${getApiBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
  const headers = new Headers(init?.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }
  if (
    init?.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers
    });
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new AutostepApiError({
      code: "NETWORK_ERROR",
      statusCode: 0,
      message: `Unable to reach Autostep API (${detail})`,
      isNetworkError: true
    });
  }

  const rawText = await response.text();
  let parsedBody: unknown;
  try {
    parsedBody = rawText.length > 0 ? JSON.parse(rawText) : {};
  } catch {
    if (!response.ok) {
      throw new AutostepApiError({
        code: `HTTP_${response.status}`,
        statusCode: response.status,
        message: rawText.slice(0, 200) || `API request failed with status ${response.status}`
      });
    }
    throw new AutostepApiError({
      code: "INVALID_JSON",
      statusCode: response.status,
      message: `Expected JSON response from ${path}`
    });
  }

  if (!response.ok) {
    const envelope = ApiErrorEnvelopeSchema.safeParse(parsedBody);
    if (envelope.success) {
      throw new AutostepApiError({
        code: envelope.data.error.code,
        statusCode: response.status,
        message: envelope.data.error.message
      });
    }
    throw new AutostepApiError({
      code: `HTTP_${response.status}`,
      statusCode: response.status,
      message: `Request to ${path} failed with HTTP ${response.status}`
    });
  }

  const validated = schema.safeParse(parsedBody);
  if (!validated.success) {
    const details = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new AutostepApiError({
      code: "SCHEMA_MISMATCH",
      statusCode: response.status,
      message: `Invalid API response for ${path}: ${details}`
    });
  }

  return validated.data;
}

export const apiClient = {
  getHealth(): Promise<HealthResponse> {
    return apiFetch("/api/v1/health", HealthResponseSchema);
  },

  listActivities(params?: {
    readonly page?: number;
    readonly limit?: number;
    readonly team?: string;
    readonly source?: string;
  }): Promise<ActivitiesPage> {
    const qs = new URLSearchParams();
    if (params?.page !== undefined) qs.set("page", String(params.page));
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    if (params?.team) qs.set("team", params.team);
    if (params?.source) qs.set("source", params.source);
    const suffix = qs.toString();
    return apiFetch(`/api/v1/activities${suffix ? `?${suffix}` : ""}`, ActivitiesPageSchema);
  },

  loadSampleActivities(): Promise<ImportSummary> {
    return apiFetch("/api/v1/activities/load-sample", ImportSummarySchema, {
      method: "POST",
      body: JSON.stringify({})
    });
  },

  importActivities(file: File, onProgress?: (percent: number) => void): Promise<ImportSummary> {
    const url = `${getApiBaseUrl()}/api/v1/activities/import`;
    const formData = new FormData();
    formData.append("file", file, file.name);

    return new Promise<ImportSummary>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", url, true);
      xhr.setRequestHeader("Accept", "application/json");

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const uploadPct = Math.round((event.loaded / event.total) * 85);
          onProgress?.(Math.min(85, Math.max(5, uploadPct)));
        }
      };

      xhr.upload.onload = () => {
        onProgress?.(92);
      };

      xhr.onerror = () => {
        reject(
          new AutostepApiError({
            code: "NETWORK_ERROR",
            statusCode: 0,
            message: "Unable to reach Autostep API during file upload",
            isNetworkError: true
          })
        );
      };

      xhr.onload = () => {
        onProgress?.(100);
        let parsedBody: unknown = {};
        try {
          parsedBody = xhr.responseText.length > 0 ? JSON.parse(xhr.responseText) : {};
        } catch {
          reject(
            new AutostepApiError({
              code: `HTTP_${xhr.status}`,
              statusCode: xhr.status,
              message: xhr.responseText.slice(0, 200) || `Import failed with HTTP ${xhr.status}`
            })
          );
          return;
        }

        if (xhr.status < 200 || xhr.status >= 300) {
          const envelope = ApiErrorEnvelopeSchema.safeParse(parsedBody);
          if (envelope.success) {
            reject(
              new AutostepApiError({
                code: envelope.data.error.code,
                statusCode: xhr.status,
                message: envelope.data.error.message
              })
            );
            return;
          }
          reject(
            new AutostepApiError({
              code: `HTTP_${xhr.status}`,
              statusCode: xhr.status,
              message: `Import failed with HTTP ${xhr.status}`
            })
          );
          return;
        }

        const validated = ImportSummarySchema.safeParse(parsedBody);
        if (!validated.success) {
          reject(
            new AutostepApiError({
              code: "SCHEMA_MISMATCH",
              statusCode: xhr.status,
              message: "Unexpected response format from /api/v1/activities/import"
            })
          );
          return;
        }

        resolve(validated.data);
      };

      onProgress?.(5);
      xhr.send(formData);
    });
  },

  async sendTestWebhook(payload?: {
    readonly duplicate?: boolean;
  }): Promise<SendTestWebhookResponse> {
    let response: Response;
    try {
      response = await fetch("/api/demo/webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload ?? {})
      });
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      throw new AutostepApiError({
        code: "NETWORK_ERROR",
        statusCode: 0,
        message: `Failed calling demo webhook route (${detail})`,
        isNetworkError: true
      });
    }

    const rawText = await response.text();
    let parsed: unknown = {};
    try {
      parsed = rawText.length > 0 ? JSON.parse(rawText) : {};
    } catch {
      throw new AutostepApiError({
        code: `HTTP_${response.status}`,
        statusCode: response.status,
        message: rawText.slice(0, 200) || `Demo webhook failed (${response.status})`
      });
    }

    if (!response.ok) {
      const envelope = ApiErrorEnvelopeSchema.safeParse(parsed);
      if (envelope.success) {
        throw new AutostepApiError({
          code: envelope.data.error.code,
          statusCode: response.status,
          message: envelope.data.error.message
        });
      }
      throw new AutostepApiError({
        code: `HTTP_${response.status}`,
        statusCode: response.status,
        message: `Demo webhook failed with HTTP ${response.status}`
      });
    }

    const validated = SendTestWebhookResponseSchema.safeParse(parsed);
    if (!validated.success) {
      throw new AutostepApiError({
        code: "SCHEMA_MISMATCH",
        statusCode: response.status,
        message: "Unexpected response from /api/demo/webhook"
      });
    }
    return validated.data;
  },

  runAnalysis(options?: {
    readonly distance_threshold?: number;
    readonly min_cluster_size?: number;
    readonly teams?: readonly string[];
    readonly sources?: readonly string[];
    readonly github_kinds?: readonly ("issue" | "pr" | "review_comment" | "commit")[];
  }): Promise<AnalysisRun> {
    return apiFetch("/api/v1/analysis/run", AnalysisRunSchema, {
      method: "POST",
      body: JSON.stringify(options ?? {})
    });
  },

  getDataQuality(params?: {
    readonly teams?: readonly string[];
    readonly sources?: readonly string[];
    readonly github_kinds?: readonly ("issue" | "pr" | "review_comment" | "commit")[];
  }): Promise<DataQualitySummary> {
    const qs = new URLSearchParams();
    if (params?.teams !== undefined && params.teams.length > 0) {
      qs.set("teams", params.teams.join(","));
    }
    if (params?.sources !== undefined && params.sources.length > 0) {
      qs.set("sources", params.sources.join(","));
    }
    if (params?.github_kinds !== undefined && params.github_kinds.length > 0) {
      qs.set("github_kinds", params.github_kinds.join(","));
    }
    const suffix = qs.toString();
    return apiFetch(
      `/api/v1/analysis/data-quality${suffix ? `?${suffix}` : ""}`,
      DataQualitySummarySchema
    );
  },

  getGitHubStatus(): Promise<GitHubConnectorStatus> {
    return apiFetch("/api/v1/connectors/github/status", GitHubConnectorStatusSchema);
  },

  getSettingsStatus(): Promise<SettingsStatus> {
    return apiFetch("/api/v1/settings/status", SettingsStatusSchema);
  },

  sendSlackTest(): Promise<SlackTestResponse> {
    return apiFetch("/api/v1/settings/slack/test", SlackTestResponseSchema, {
      method: "POST",
      body: JSON.stringify({})
    });
  },

  syncGitHub(payload?: {
    readonly since?: string;
    readonly repos?: readonly string[];
    readonly kinds?: readonly ("issues" | "pull_requests" | "review_comments" | "commits")[];
  }): Promise<GitHubSyncResponse> {
    return apiFetch("/api/v1/connectors/github/sync", GitHubSyncResponseSchema, {
      method: "POST",
      body: JSON.stringify(payload ?? {})
    });
  },

  getAnalysisRun(runId: number): Promise<AnalysisRun> {
    return apiFetch(`/api/v1/analysis/runs/${runId}`, AnalysisRunSchema);
  },

  listAnalysisRuns(limit = 5): Promise<AnalysisRunsList> {
    return apiFetch(`/api/v1/analysis/runs?limit=${limit}`, AnalysisRunsListSchema);
  },

  listOpportunities(params?: {
    readonly team?: string;
    readonly status?: string;
    readonly limit?: number;
  }): Promise<OpportunitiesListResponse> {
    const qs = new URLSearchParams();
    if (params?.team) qs.set("team", params.team);
    if (params?.status) qs.set("status", params.status);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    const suffix = qs.toString();
    return apiFetch(
      `/api/v1/opportunities${suffix ? `?${suffix}` : ""}`,
      OpportunitiesListResponseSchema
    );
  },

  getOpportunityDetail(id: number): Promise<OpportunityDetail> {
    return apiFetch(`/api/v1/opportunities/${id}`, OpportunityDetailResponseSchema);
  },

  getRoiSummary(): Promise<PortfolioRoiSummary> {
    return apiFetch("/api/v1/roi/summary", PortfolioRoiSummarySchema);
  },

  getClusterRoi(clusterId: number): Promise<ClusterRoiReport> {
    return apiFetch(`/api/v1/roi/clusters/${clusterId}`, ClusterRoiReportSchema);
  },

  listWebhookEvents(limit = 25): Promise<WebhookEventsResponse> {
    return apiFetch(`/api/v1/webhooks/events?limit=${limit}`, WebhookEventsResponseSchema);
  },

  listAutomations(): Promise<{
    readonly items: readonly AutomationRecord[];
    readonly total: number;
  }> {
    return apiFetch("/api/v1/automations", AutomationsListSchema);
  },

  listAutomationRuns(limit = 25): Promise<{
    readonly items: readonly AutomationRunItem[];
    readonly total: number;
  }> {
    return apiFetch(`/api/v1/automations/runs?limit=${limit}`, AutomationRunsListSchema);
  },

  listCrmLeads(
    limit = 50
  ): Promise<{ readonly items: readonly LeadItem[]; readonly total: number }> {
    return apiFetch(`/api/v1/automations/leads?limit=${limit}`, LeadsListSchema);
  },

  deployAutomation(payload?: {
    readonly cluster_id?: number;
    readonly minutes_saved_per_run?: number;
  }): Promise<DeployAutomationResponse> {
    return apiFetch("/api/v1/automations/deploy", DeployAutomationResponseSchema, {
      method: "POST",
      body: JSON.stringify(payload ?? {})
    });
  },

  simulateAfterData(payload?: {
    readonly cluster_id?: number;
    readonly weeks?: number;
    readonly residual_ratio?: number;
  }): Promise<SimulateAfterDataResponse> {
    return apiFetch("/api/v1/dev/simulate-after-data", SimulateAfterDataResponseSchema, {
      method: "POST",
      body: JSON.stringify(payload ?? {})
    });
  }
};
