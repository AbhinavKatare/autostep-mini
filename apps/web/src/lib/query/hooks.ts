"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "../api/client";
import type { AnalysisRun } from "../api/schemas";
import { toast } from "../toast-bus";

export const queryKeys = {
  health: ["health"] as const,
  activities: (params?: {
    readonly page?: number;
    readonly limit?: number;
    readonly team?: string;
  }) => ["activities", params ?? {}] as const,
  analysisRuns: ["analysis", "runs"] as const,
  analysisRun: (runId: number) => ["analysis", "runs", runId] as const,
  dataQuality: (params?: {
    readonly teams?: readonly string[];
    readonly sources?: readonly string[];
    readonly github_kinds?: readonly ("issue" | "pr" | "review_comment" | "commit")[];
  }) => ["analysis", "data-quality", params ?? {}] as const,
  githubStatus: ["connectors", "github", "status"] as const,
  settingsStatus: ["settings", "status"] as const,
  opportunities: (params?: { readonly team?: string; readonly limit?: number }) =>
    ["opportunities", params ?? {}] as const,
  opportunityDetail: (id: number) => ["opportunities", id] as const,
  roiSummary: ["roi", "summary"] as const,
  clusterRoi: (clusterId: number) => ["roi", "clusters", clusterId] as const,
  webhookEvents: (limit: number) => ["webhooks", "events", limit] as const,
  automations: ["automations"] as const,
  automationRuns: (limit: number) => ["automations", "runs", limit] as const,
  crmLeads: (limit: number) => ["automations", "leads", limit] as const
};

export function useHealthQuery() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: () => apiClient.getHealth(),
    meta: { silentError: true },
    refetchInterval: 30_000
  });
}

export function useActivitiesQuery(params?: {
  readonly page?: number;
  readonly limit?: number;
  readonly team?: string;
  readonly source?: string;
}) {
  return useQuery({
    queryKey: queryKeys.activities(params),
    queryFn: () => apiClient.listActivities(params)
  });
}

export function useLatestAnalysisRunQuery() {
  return useQuery({
    queryKey: queryKeys.analysisRuns,
    queryFn: async () => {
      const res = await apiClient.listAnalysisRuns(1);
      return res.items[0] ?? null;
    }
  });
}

export function useAnalysisRunQuery(runId: number | null) {
  return useQuery({
    queryKey: runId !== null ? queryKeys.analysisRun(runId) : ["analysis", "runs", "none"],
    queryFn: () => {
      if (runId === null) {
        throw new Error("Run ID is required");
      }
      return apiClient.getAnalysisRun(runId);
    },
    enabled: runId !== null,
    refetchInterval: (query) => {
      const data = query.state.data as AnalysisRun | undefined;
      if (data === undefined || data.status === "running") {
        return 1_000;
      }
      return false;
    }
  });
}

export function useOpportunitiesQuery(params?: {
  readonly team?: string;
  readonly limit?: number;
}) {
  return useQuery({
    queryKey: queryKeys.opportunities(params),
    queryFn: () => apiClient.listOpportunities(params)
  });
}

export function useOpportunityDetailQuery(id: number | null) {
  return useQuery({
    queryKey: id !== null ? queryKeys.opportunityDetail(id) : ["opportunities", "none"],
    queryFn: () => {
      if (id === null) {
        throw new Error("Opportunity ID is required");
      }
      return apiClient.getOpportunityDetail(id);
    },
    enabled: id !== null
  });
}

export function useRoiSummaryQuery() {
  return useQuery({
    queryKey: queryKeys.roiSummary,
    queryFn: () => apiClient.getRoiSummary()
  });
}

export function useWebhookEventsQuery(
  limit = 25,
  options?: { readonly refetchIntervalMs?: number }
) {
  return useQuery({
    queryKey: queryKeys.webhookEvents(limit),
    queryFn: () => apiClient.listWebhookEvents(limit),
    ...(options?.refetchIntervalMs !== undefined
      ? { refetchInterval: options.refetchIntervalMs }
      : {})
  });
}

export function useAutomationsQuery() {
  return useQuery({
    queryKey: queryKeys.automations,
    queryFn: () => apiClient.listAutomations()
  });
}

export function useAutomationRunsQuery(
  limit = 25,
  options?: { readonly refetchIntervalMs?: number }
) {
  return useQuery({
    queryKey: queryKeys.automationRuns(limit),
    queryFn: () => apiClient.listAutomationRuns(limit),
    ...(options?.refetchIntervalMs !== undefined
      ? { refetchInterval: options.refetchIntervalMs }
      : {})
  });
}

export function useCrmLeadsQuery(limit = 50, options?: { readonly refetchIntervalMs?: number }) {
  return useQuery({
    queryKey: queryKeys.crmLeads(limit),
    queryFn: () => apiClient.listCrmLeads(limit),
    ...(options?.refetchIntervalMs !== undefined
      ? { refetchInterval: options.refetchIntervalMs }
      : {})
  });
}

export function useDataQualityQuery(params?: {
  readonly teams?: readonly string[];
  readonly sources?: readonly string[];
  readonly github_kinds?: readonly ("issue" | "pr" | "review_comment" | "commit")[];
}) {
  return useQuery({
    queryKey: queryKeys.dataQuality(params),
    queryFn: () => apiClient.getDataQuality(params)
  });
}

export function useGitHubStatusQuery() {
  return useQuery({
    queryKey: queryKeys.githubStatus,
    queryFn: () => apiClient.getGitHubStatus(),
    meta: { silentError: true }
  });
}

export function useSettingsStatusQuery() {
  return useQuery({
    queryKey: queryKeys.settingsStatus,
    queryFn: () => apiClient.getSettingsStatus(),
    refetchInterval: 15_000
  });
}

export function useSendSlackTestMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.sendSlackTest(),
    async onSuccess(res) {
      await queryClient.invalidateQueries({ queryKey: queryKeys.settingsStatus });
      toast.success("Slack test sent", res.message);
    }
  });
}

export function useSyncGitHubMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload?: {
      readonly since?: string;
      readonly repos?: readonly string[];
      readonly kinds?: readonly ("issues" | "pull_requests" | "review_comments" | "commits")[];
    }) => apiClient.syncGitHub(payload),
    async onSuccess(res) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["activities"] }),
        queryClient.invalidateQueries({ queryKey: ["analysis", "data-quality"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.githubStatus }),
        queryClient.invalidateQueries({ queryKey: queryKeys.settingsStatus })
      ]);
      toast.success(
        "GitHub sync complete",
        `Fetched ${res.fetched} items across ${res.repositories.length} repo(s); inserted ${res.inserted} (${res.skipped} skipped).`
      );
    }
  });
}

export function useLoadSampleDataMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.loadSampleActivities(),
    async onSuccess(summary) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["activities"] }),
        queryClient.invalidateQueries({ queryKey: ["analysis", "data-quality"] })
      ]);
      toast.success(
        "Sample data loaded",
        `Inserted ${summary.inserted} activities (${summary.skipped} duplicates skipped).`
      );
    }
  });
}

export function useImportActivitiesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      file,
      onProgress
    }: {
      readonly file: File;
      readonly onProgress?: (percent: number) => void;
    }) => apiClient.importActivities(file, onProgress),
    async onSuccess(summary) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["activities"] }),
        queryClient.invalidateQueries({ queryKey: ["analysis", "data-quality"] })
      ]);
      if (summary.errors.length === 0) {
        toast.success(
          "Import complete",
          `Inserted ${summary.inserted} activities (${summary.skipped} skipped as duplicates).`
        );
      } else {
        toast.info(
          "Import finished with warnings",
          `Inserted ${summary.inserted}, skipped ${summary.skipped}, ${summary.errors.length} row error(s).`
        );
      }
    }
  });
}

export function useSendTestWebhookMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload?: { readonly duplicate?: boolean }) => apiClient.sendTestWebhook(payload),
    async onSuccess(res) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["webhooks"] }),
        queryClient.invalidateQueries({ queryKey: ["automations"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.roiSummary })
      ]);
      toast.success(
        "Test webhook sent",
        `Event #${res.event_id} (${res.sample_lead.email}) accepted with valid HMAC signature.`
      );
    }
  });
}

export function useRunAnalysisMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (options?: {
      readonly distance_threshold?: number;
      readonly min_cluster_size?: number;
      readonly teams?: readonly string[];
      readonly sources?: readonly string[];
      readonly github_kinds?: readonly ("issue" | "pr" | "review_comment" | "commit")[];
    }) => apiClient.runAnalysis(options),
    async onSuccess(run) {
      await queryClient.invalidateQueries({ queryKey: queryKeys.analysisRuns });
      toast.info("Analysis started", `Tracking pipeline run #${run.id}.`);
    }
  });
}

export function useDeployAutomationMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload?: {
      readonly cluster_id?: number;
      readonly minutes_saved_per_run?: number;
    }) => apiClient.deployAutomation(payload),
    async onSuccess(res) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["opportunities"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.roiSummary }),
        queryClient.invalidateQueries({ queryKey: queryKeys.automations })
      ]);
      toast.success(
        "Automation deployed",
        `"${res.automation.name}" active (${res.baseline_minutes_per_run}m saved/run).`
      );
    }
  });
}

export function useSimulateAfterDataMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload?: {
      readonly cluster_id?: number;
      readonly weeks?: number;
      readonly residual_ratio?: number;
    }) => apiClient.simulateAfterData(payload),
    async onSuccess(res) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.roiSummary }),
        queryClient.invalidateQueries({ queryKey: ["activities"] }),
        queryClient.invalidateQueries({ queryKey: ["opportunities"] }),
        queryClient.invalidateQueries({ queryKey: ["webhooks"] }),
        queryClient.invalidateQueries({ queryKey: ["automations"] })
      ]);
      toast.success(
        "Illustrative after-data simulated (dev only)",
        `Added ${res.weeks_simulated} illustrative weeks (${res.simulated_webhook_runs_inserted} runs) for "${res.roi.cluster.label}".`
      );
    }
  });
}
