import { isAbsolute, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { createMlClient, type MlClient } from "../clients/ml-client.js";
import type { AppConfig } from "../config.js";
import { openDatabase, type DatabaseClient, type Db } from "../db/client.js";
import { REPO_ROOT, resolveDatabasePath } from "../db/paths.js";
import { createGroqLlmClient, type GroqSdkLike, type LlmClient } from "../llm/client.js";
import { DEFAULT_SAMPLE_ACTIVITY_PATH } from "../services/activity-import.js";
import { createAgentChatService, type AgentChatService } from "../services/agent-chat.js";
import type { AgentSessionStore } from "../services/agent-memory.js";
import { createApiToolsBackend } from "../services/agent-tool-backend.js";
import { createAnalysisRunner, type AnalysisRunner } from "../services/analysis-pipeline.js";
import { createGroqClusterLabeler, type ClusterLabeler } from "../services/cluster-labeler.js";
import { createGitHubConnector, type GitHubConnector } from "../connectors/github.js";
import { createOpportunityRanker, type OpportunityRanker } from "../services/opportunity-ranker.js";
import {
  createGitHubIssueTriageHandler,
  createRetriageIssueRunner,
  DEFAULT_GITHUB_TRIAGE_MINUTES_SAVED,
  type GitHubTriageClient,
  type RetriageIssueRunner
} from "../services/github-issue-triage.js";
import { createGitHubLiveService, type GitHubLiveClient } from "../services/github-live.js";
import { registerBuiltInAutomationHandlers } from "../services/lead-crm-automation.js";
import {
  createAutomationHandlerRegistry,
  createWebhookProcessor,
  type AutomationHandlerRegistry,
  type WebhookProcessor
} from "../services/webhook-processor.js";

declare module "fastify" {
  interface FastifyInstance {
    readonly config: AppConfig;
    readonly db: Db;
    readonly mlClient: MlClient;
    readonly sampleDataPath: string;
    readonly analysisRunner: AnalysisRunner;
    readonly webhookProcessor: WebhookProcessor;
    readonly agentChat: AgentChatService;
    readonly llmClient: LlmClient;
    readonly slackFetch: typeof fetch;
    readonly githubConnector: GitHubConnector;
    readonly githubLive: GitHubLiveClient;
    readonly retriageIssueRunner: RetriageIssueRunner;
  }
}

export interface ContextPluginOptions {
  readonly config: AppConfig;
  readonly dbClient?: DatabaseClient;
  readonly mlClient?: MlClient;
  readonly sampleDataPath?: string;
  readonly labeler?: ClusterLabeler;
  readonly ranker?: OpportunityRanker;
  readonly webhookRegistry?: AutomationHandlerRegistry;
  readonly slackFetch?: typeof fetch;
  readonly llmClient?: LlmClient;
  readonly agentSdkClient?: GroqSdkLike;
  readonly agentPromptsDir?: string;
  readonly agentMaxIterations?: number;
  readonly agentSessionStore?: AgentSessionStore;
  readonly githubConnector?: GitHubConnector;
  readonly githubLive?: GitHubLiveClient;
  readonly githubFetch?: typeof fetch;
  readonly triageGitHubClient?: GitHubTriageClient;
}

async function contextPlugin(app: FastifyInstance, options: ContextPluginOptions): Promise<void> {
  let ownedSqliteToClose: DatabaseClient["sqlite"] | undefined;
  let activeDbClient = options.dbClient;

  if (activeDbClient === undefined) {
    const dbPathResult = resolveDatabasePath(options.config.databasePath);
    if (!dbPathResult.ok) {
      throw new Error(dbPathResult.error);
    }
    const opened = openDatabase(dbPathResult.value);
    if (!opened.ok) {
      throw opened.error;
    }
    activeDbClient = opened.value;
    ownedSqliteToClose = opened.value.sqlite;
  }

  const activeMlClient =
    options.mlClient ??
    createMlClient({
      baseUrl: options.config.mlServiceUrl,
      timeoutMs: options.config.mlTimeoutMs,
      maxRetries: options.config.mlMaxRetries
    });

  const configuredCacheDir =
    options.config.llmCacheDir !== undefined
      ? isAbsolute(options.config.llmCacheDir)
        ? options.config.llmCacheDir
        : resolve(REPO_ROOT, options.config.llmCacheDir)
      : options.config.nodeEnv !== "test" && options.agentSdkClient === undefined
        ? resolve(REPO_ROOT, "data/.llm-cache")
        : undefined;

  const demoCacheDir = isAbsolute(options.config.demoCacheDir)
    ? options.config.demoCacheDir
    : resolve(REPO_ROOT, options.config.demoCacheDir);

  const activeLlmClient =
    options.llmClient ??
    createGroqLlmClient({
      model: options.config.groqModel,
      logger: app.log,
      ...(options.config.groqApiKey !== undefined ? { apiKey: options.config.groqApiKey } : {}),
      ...(options.agentSdkClient !== undefined ? { sdkClient: options.agentSdkClient } : {}),
      ...(configuredCacheDir !== undefined ? { cacheDir: configuredCacheDir } : {})
    });

  const activeLabeler =
    options.labeler ??
    createGroqClusterLabeler({
      llmClient: activeLlmClient,
      logger: app.log
    });

  const activeRanker = options.ranker ?? createOpportunityRanker(options.config.scoring);

  const analysisRunner = createAnalysisRunner({
    db: activeDbClient.db,
    mlClient: activeMlClient,
    logger: app.log,
    labeler: activeLabeler,
    ranker: activeRanker
  });

  const defaultRegistry = registerBuiltInAutomationHandlers(createAutomationHandlerRegistry(), {
    ...(options.config.slackWebhookUrl !== undefined
      ? { slackWebhookUrl: options.config.slackWebhookUrl }
      : {}),
    ...(options.slackFetch !== undefined ? { fetchImpl: options.slackFetch } : {})
  });
  defaultRegistry.register(
    createGitHubIssueTriageHandler({
      llmClient: activeLlmClient,
      dryRun: options.config.dryRun ?? false,
      defaultMinutesSaved:
        options.config.githubTriageMinutesSaved ?? DEFAULT_GITHUB_TRIAGE_MINUTES_SAVED,
      ...(options.triageGitHubClient !== undefined
        ? { githubClient: options.triageGitHubClient }
        : {}),
      ...(options.config.githubToken !== undefined
        ? { githubToken: options.config.githubToken }
        : {}),
      ...(options.githubFetch !== undefined ? { githubFetch: options.githubFetch } : {}),
      ...(options.config.slackWebhookUrl !== undefined
        ? { slackWebhookUrl: options.config.slackWebhookUrl }
        : {}),
      ...(options.slackFetch !== undefined ? { slackFetch: options.slackFetch } : {}),
      demoCacheDir,
      recordedFallback: options.config.demoRecordedFallback
    })
  );

  const webhookProcessor = createWebhookProcessor({
    db: activeDbClient.db,
    logger: app.log,
    registry: options.webhookRegistry ?? defaultRegistry
  });

  const githubLive =
    options.githubLive ??
    createGitHubLiveService({
      db: activeDbClient.db,
      ...(options.config.githubToken !== undefined ? { token: options.config.githubToken } : {}),
      ...(options.githubFetch !== undefined ? { fetchImpl: options.githubFetch } : {}),
      cacheDir: demoCacheDir,
      recordedFallback: options.config.demoRecordedFallback
    });

  const retriageIssueRunner = createRetriageIssueRunner({
    db: activeDbClient.db,
    llmClient: activeLlmClient,
    logger: app.log,
    dryRun: options.config.dryRun ?? false,
    defaultMinutesSaved:
      options.config.githubTriageMinutesSaved ?? DEFAULT_GITHUB_TRIAGE_MINUTES_SAVED,
    ...(options.triageGitHubClient !== undefined
      ? { githubClient: options.triageGitHubClient }
      : {}),
    ...(options.config.githubToken !== undefined
      ? { githubToken: options.config.githubToken }
      : {}),
    ...(options.githubFetch !== undefined ? { githubFetch: options.githubFetch } : {}),
    ...(options.config.slackWebhookUrl !== undefined
      ? { slackWebhookUrl: options.config.slackWebhookUrl }
      : {}),
    ...(options.slackFetch !== undefined ? { slackFetch: options.slackFetch } : {})
  });

  const agentBackend = createApiToolsBackend({
    db: activeDbClient.db,
    mlClient: activeMlClient,
    scoringConfig: options.config.scoring,
    roiConfig: options.config.roi,
    githubLive,
    retriageRunner: retriageIssueRunner
  });

  const agentChat = createAgentChatService({
    backend: agentBackend,
    llmClient: activeLlmClient,
    logger: app.log,
    ...(options.agentPromptsDir !== undefined ? { promptsDir: options.agentPromptsDir } : {}),
    ...(options.agentMaxIterations !== undefined
      ? { maxIterations: options.agentMaxIterations }
      : {}),
    ...(options.agentSessionStore !== undefined ? { sessionStore: options.agentSessionStore } : {})
  });

  const githubConnector =
    options.githubConnector ??
    createGitHubConnector({
      db: activeDbClient.db,
      repos: options.config.githubRepos,
      logger: app.log,
      ...(options.config.githubToken !== undefined ? { token: options.config.githubToken } : {}),
      ...(options.githubFetch !== undefined ? { fetchImpl: options.githubFetch } : {})
    });

  app.decorate("config", options.config);
  app.decorate("db", activeDbClient.db);
  app.decorate("mlClient", activeMlClient);
  app.decorate("sampleDataPath", options.sampleDataPath ?? DEFAULT_SAMPLE_ACTIVITY_PATH);
  app.decorate("analysisRunner", analysisRunner);
  app.decorate("webhookProcessor", webhookProcessor);
  app.decorate("agentChat", agentChat);
  app.decorate("llmClient", activeLlmClient);
  app.decorate("slackFetch", options.slackFetch ?? globalThis.fetch);
  app.decorate("githubConnector", githubConnector);
  app.decorate("githubLive", githubLive);
  app.decorate("retriageIssueRunner", retriageIssueRunner);

  app.addHook("onClose", async () => {
    await Promise.all([analysisRunner.onIdle(), webhookProcessor.onIdle()]);
    if (ownedSqliteToClose !== undefined) {
      ownedSqliteToClose.close();
    }
  });
}

export default fp(contextPlugin, {
  name: "autostep-context"
});
