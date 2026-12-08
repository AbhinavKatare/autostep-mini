import type { FastifyBaseLogger } from "fastify";
import { z } from "zod";
import type { Cluster } from "../db/models.js";
import type { ActivityRow } from "../db/repositories/activities.repo.js";
import type { ClusterLabelPatch } from "../db/repositories/clusters.repo.js";
import {
  createGroqLlmClient,
  DEFAULT_GROQ_MODEL,
  type GroqSdkLike,
  type LlmChatMessage,
  type LlmClient
} from "../llm/client.js";
import { err, ok, type Result } from "../result.js";
import { loadPromptTemplate, PROMPTS_DIR, renderPromptTemplate } from "./prompt-loader.js";

export const MAX_REPRESENTATIVES_FOR_LABELING = 8;

export const CLUSTER_LABELING_PROMPT_FILES = {
  system: "cluster-labeling.v1.system.txt",
  user: "cluster-labeling.v1.user.txt",
  retry: "cluster-labeling.v1.retry.txt"
} as const;

export const LlmClusterLabelSchema = z.object({
  label: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(800),
  ease_score: z.number().int().min(1).max(5),
  ease_rationale: z.string().trim().min(1).max(800),
  suggested_automation: z.string().trim().min(1).max(800),
  risks: z.array(z.string().trim().min(1).max(400)).max(12)
});

export type LlmClusterLabel = z.infer<typeof LlmClusterLabelSchema>;

export interface ClusterLabelDetails {
  readonly clusterId: number;
  readonly suggestedAutomation: string;
  readonly risks: readonly string[];
  readonly usedFallback: boolean;
  readonly retried: boolean;
  readonly model: string;
}

export interface ClusterLabelingOutcome {
  readonly patches: readonly ClusterLabelPatch[];
  readonly details: readonly ClusterLabelDetails[];
}

export interface ClusterLabelingInput {
  readonly cluster: Cluster;
  readonly representativeActivities: readonly ActivityRow[];
  readonly allMemberActivities: readonly ActivityRow[];
}

export interface ClusterLabeler {
  labelClusters(
    inputs: readonly ClusterLabelingInput[]
  ): Promise<Result<ClusterLabelingOutcome, Error>>;
}

export interface GroqLabelerOptions {
  readonly llmClient?: LlmClient;
  readonly apiKey?: string;
  readonly model?: string;
  readonly sdkClient?: GroqSdkLike;
  readonly cacheDir?: string;
  readonly logger?: FastifyBaseLogger;
  readonly promptsDir?: string;
  readonly maxTokens?: number;
}

interface PromptBundle {
  readonly system: string;
  readonly user: string;
  readonly retry: string;
}

interface ClusterStatsForPrompt {
  readonly count: number;
  readonly avgMinutes: number;
  readonly toolsInvolved: readonly string[];
  readonly peopleCount: number;
  readonly representatives: readonly ActivityRow[];
}

export function selectUpToEightRepresentatives(
  representativeActivities: readonly ActivityRow[],
  allMemberActivities: readonly ActivityRow[]
): ActivityRow[] {
  const chosen: ActivityRow[] = [];
  const seenIds = new Set<string>();

  for (const item of representativeActivities) {
    if (chosen.length >= MAX_REPRESENTATIVES_FOR_LABELING) break;
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id);
      chosen.push(item);
    }
  }

  for (const item of allMemberActivities) {
    if (chosen.length >= MAX_REPRESENTATIVES_FOR_LABELING) break;
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id);
      chosen.push(item);
    }
  }

  return chosen;
}

export function computeClusterStatsForPrompt(input: ClusterLabelingInput): ClusterStatsForPrompt {
  const members =
    input.allMemberActivities.length > 0
      ? input.allMemberActivities
      : input.representativeActivities;

  const count = input.cluster.taskCount > 0 ? input.cluster.taskCount : members.length;
  const totalMinutes =
    input.cluster.totalMinutes > 0
      ? input.cluster.totalMinutes
      : members.reduce((sum, item) => sum + item.minutesSpent, 0);
  const avgMinutes = count > 0 ? Math.round((totalMinutes / count) * 10) / 10 : 0;

  const toolsInvolved = Array.from(new Set(members.map((m) => m.toolSource))).sort();
  const peopleCount = new Set(members.map((m) => m.person)).size;
  const representatives = selectUpToEightRepresentatives(
    input.representativeActivities,
    input.allMemberActivities
  );

  return {
    count,
    avgMinutes,
    toolsInvolved,
    peopleCount,
    representatives
  };
}

function formatRepresentativeList(representatives: readonly ActivityRow[]): string {
  return representatives
    .map(
      (item, idx) =>
        `${idx + 1}. [${item.id}] (${item.team} | ${item.toolSource} | ${item.minutesSpent}m) ${item.title} — ${item.description}`
    )
    .join("\n");
}

function stripOptionalCodeFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenceMatch !== null && fenceMatch[1] !== undefined) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

export function parseStrictLlmClusterJson(rawText: string): Result<LlmClusterLabel, string> {
  const cleaned = stripOptionalCodeFences(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(`Invalid JSON syntax: ${detail}`);
  }

  const validated = LlmClusterLabelSchema.safeParse(parsedJson);
  if (!validated.success) {
    const issues = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    return err(`JSON schema validation failed: ${issues}`);
  }

  return ok(validated.data);
}

function formatClusterRationale(parsed: LlmClusterLabel): string {
  const risksText = parsed.risks.length > 0 ? parsed.risks.join("; ") : "None identified";
  return `${parsed.ease_rationale}\nSuggested automation: ${parsed.suggested_automation}\nRisks: ${risksText}`;
}

function buildFallbackPatch(
  input: ClusterLabelingInput,
  stats: ClusterStatsForPrompt,
  reason: string,
  model: string
): { readonly patch: ClusterLabelPatch; readonly detail: ClusterLabelDetails } {
  const topRepresentative = stats.representatives[0] ?? input.allMemberActivities[0];
  const label = topRepresentative?.title ?? input.cluster.label;
  const toolsText = stats.toolsInvolved.join(", ") || "unknown tools";
  const summary = `Recurring pattern of ${stats.count} tasks across ${stats.peopleCount} people using ${toolsText} (avg ${stats.avgMinutes}m/task).`;
  const suggestedAutomation = `Automate recurring ${toolsText} workflow via scheduled script or webhook trigger.`;
  const risks = ["Verify edge cases before enabling unsupervised runs"];

  return {
    patch: {
      clusterId: input.cluster.id,
      label,
      summary,
      easeScore: 3,
      rationale: `${reason}\nSuggested automation: ${suggestedAutomation}\nRisks: ${risks.join("; ")}`
    },
    detail: {
      clusterId: input.cluster.id,
      suggestedAutomation,
      risks,
      usedFallback: true,
      retried: false,
      model
    }
  };
}

async function loadPromptBundle(promptsDir: string): Promise<Result<PromptBundle, Error>> {
  const [sysRes, userRes, retryRes] = await Promise.all([
    loadPromptTemplate(CLUSTER_LABELING_PROMPT_FILES.system, promptsDir),
    loadPromptTemplate(CLUSTER_LABELING_PROMPT_FILES.user, promptsDir),
    loadPromptTemplate(CLUSTER_LABELING_PROMPT_FILES.retry, promptsDir)
  ]);

  if (!sysRes.ok) return sysRes;
  if (!userRes.ok) return userRes;
  if (!retryRes.ok) return retryRes;

  return ok({
    system: sysRes.value,
    user: userRes.value,
    retry: retryRes.value
  });
}

async function labelSingleCluster(
  input: ClusterLabelingInput,
  stats: ClusterStatsForPrompt,
  prompts: PromptBundle,
  llmClient: LlmClient,
  options: {
    readonly maxTokens: number;
    readonly logger?: FastifyBaseLogger;
  }
): Promise<{ readonly patch: ClusterLabelPatch; readonly detail: ClusterLabelDetails }> {
  const userPrompt = renderPromptTemplate(prompts.user, {
    count: String(stats.count),
    avg_minutes: String(stats.avgMinutes),
    tools_involved: stats.toolsInvolved.join(", ") || "unknown",
    people_count: String(stats.peopleCount),
    representative_activities: formatRepresentativeList(stats.representatives)
  });

  const messages: LlmChatMessage[] = [
    { role: "system", content: prompts.system },
    { role: "user", content: userPrompt }
  ];

  const llmRes = await llmClient.chatJson(messages, LlmClusterLabelSchema, {
    maxTokens: options.maxTokens,
    temperature: 0,
    buildRetryPrompt: (validationError, previousOutput) =>
      renderPromptTemplate(prompts.retry, {
        validation_error: validationError,
        previous_output: previousOutput.slice(0, 1200)
      })
  });

  if (!llmRes.ok) {
    options.logger?.warn(
      { clusterId: input.cluster.id, reason: llmRes.error.message },
      "Groq cluster labeling failed; falling back to heuristic label"
    );
    return buildFallbackPatch(
      input,
      stats,
      `Fallback heuristic label (Groq error: ${llmRes.error.message})`,
      llmClient.model
    );
  }

  const parsed = llmRes.value.data;
  return {
    patch: {
      clusterId: input.cluster.id,
      label: parsed.label,
      summary: parsed.summary,
      easeScore: parsed.ease_score,
      rationale: formatClusterRationale(parsed)
    },
    detail: {
      clusterId: input.cluster.id,
      suggestedAutomation: parsed.suggested_automation,
      risks: parsed.risks,
      usedFallback: false,
      retried: llmRes.value.retried,
      model: llmRes.value.model
    }
  };
}

export function createGroqClusterLabeler(options: GroqLabelerOptions): ClusterLabeler {
  const maxTokens = options.maxTokens ?? 512;
  const promptsDir = options.promptsDir ?? PROMPTS_DIR;

  const llmClient: LlmClient =
    options.llmClient ??
    createGroqLlmClient({
      model: options.model ?? DEFAULT_GROQ_MODEL,
      ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
      ...(options.sdkClient !== undefined ? { sdkClient: options.sdkClient } : {}),
      ...(options.cacheDir !== undefined ? { cacheDir: options.cacheDir } : {}),
      ...(options.logger !== undefined ? { logger: options.logger } : {})
    });

  return {
    async labelClusters(
      inputs: readonly ClusterLabelingInput[]
    ): Promise<Result<ClusterLabelingOutcome, Error>> {
      if (inputs.length === 0) {
        return ok({ patches: [], details: [] });
      }

      if (!llmClient.isConfigured) {
        options.logger?.warn(
          "GROQ_API_KEY not configured; using graceful heuristic fallback for cluster labeling"
        );
        const fallbacks = inputs.map((input) => {
          const stats = computeClusterStatsForPrompt(input);
          return buildFallbackPatch(
            input,
            stats,
            "Fallback heuristic label (GROQ_API_KEY missing)",
            llmClient.model
          );
        });
        return ok({
          patches: fallbacks.map((f) => f.patch),
          details: fallbacks.map((f) => f.detail)
        });
      }

      const promptBundleRes = await loadPromptBundle(promptsDir);
      if (!promptBundleRes.ok) {
        options.logger?.warn(
          { err: promptBundleRes.error },
          "Failed loading prompt templates; falling back to heuristic labels"
        );
        const fallbacks = inputs.map((input) => {
          const stats = computeClusterStatsForPrompt(input);
          return buildFallbackPatch(
            input,
            stats,
            "Fallback heuristic label (prompt template load error)",
            llmClient.model
          );
        });
        return ok({
          patches: fallbacks.map((f) => f.patch),
          details: fallbacks.map((f) => f.detail)
        });
      }

      // LlmClient enforces max-2 in-flight concurrency and exponential backoff on 429/5xx
      const outcomes = await Promise.all(
        inputs.map((input) => {
          const stats = computeClusterStatsForPrompt(input);
          return labelSingleCluster(input, stats, promptBundleRes.value, llmClient, {
            maxTokens,
            ...(options.logger !== undefined ? { logger: options.logger } : {})
          });
        })
      );

      return ok({
        patches: outcomes.map((o) => o.patch),
        details: outcomes.map((o) => o.detail)
      });
    }
  };
}

export function createStubClusterLabeler(): ClusterLabeler {
  return {
    async labelClusters(
      inputs: readonly ClusterLabelingInput[]
    ): Promise<Result<ClusterLabelingOutcome, Error>> {
      const outcomes = inputs.map((input) => {
        const stats = computeClusterStatsForPrompt(input);
        return buildFallbackPatch(
          input,
          stats,
          "Stub labeler placeholder; replace with LLM workflow labeling.",
          "stub"
        );
      });
      return ok({
        patches: outcomes.map((o) => o.patch),
        details: outcomes.map((o) => ({ ...o.detail, usedFallback: false }))
      });
    }
  };
}
