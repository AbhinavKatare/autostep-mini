import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import Fastify, { type FastifyInstance } from "fastify";
import type { MlClient } from "./clients/ml-client.js";
import { loadConfig, type AppConfig } from "./config.js";
import type { DatabaseClient } from "./db/client.js";
import contextPlugin from "./plugins/context.js";
import corsPlugin from "./plugins/cors.js";
import errorHandlerPlugin from "./plugins/error-handler.js";
import multipartPlugin from "./plugins/multipart.js";
import swaggerPlugin from "./plugins/swagger.js";
import { err, ok, type Result } from "./result.js";
import {
  createHealthPayload,
  HealthResponseSchema,
  OPENAPI_HEALTH_RESPONSE_SCHEMA,
  type HealthResponse
} from "./routes/v1/health.routes.js";
import type { GitHubConnector } from "./connectors/github.js";
import type { GroqSdkLike, LlmClient } from "./llm/client.js";
import type { AgentSessionStore } from "./services/agent-memory.js";
import type { ClusterLabeler } from "./services/cluster-labeler.js";
import type { GitHubTriageClient } from "./services/github-issue-triage.js";
import type { GitHubLiveClient } from "./services/github-live.js";
import type { OpportunityRanker } from "./services/opportunity-ranker.js";
import type { AutomationHandlerRegistry } from "./services/webhook-processor.js";
import v1Routes from "./routes/v1/index.js";

export { HealthResponseSchema, type HealthResponse };

const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(req: IncomingMessage): string {
  const headerVal = req.headers["x-request-id"];
  const candidate = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof candidate === "string" && SAFE_REQUEST_ID_PATTERN.test(candidate)) {
    return candidate;
  }
  return `req_${randomUUID()}`;
}

export interface BuildServerOptions {
  readonly config?: AppConfig;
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

export async function buildServer(
  options?: BuildServerOptions
): Promise<Result<FastifyInstance, Error>> {
  let resolvedConfig = options?.config;
  if (resolvedConfig === undefined) {
    const configResult = loadConfig();
    if (!configResult.ok) {
      return err(new Error(configResult.error));
    }
    resolvedConfig = configResult.value;
  }

  const app = Fastify({
    requestIdHeader: "x-request-id",
    genReqId: resolveRequestId,
    logger: {
      name: "autostep-mini-api",
      level: resolvedConfig.logLevel,
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.headers['x-api-key']",
          "req.headers['x-signature']",
          "req.headers['x-slack-signature']",
          "req.headers['x-webhook-signature']",
          "req.headers['x-hub-signature-256']",
          "*.apiKey",
          "*.api_key",
          "*.token",
          "*.auth",
          "*.groqApiKey",
          "*.githubToken",
          "*.github_token",
          "*.githubWebhookSecret",
          "*.github_webhook_secret",
          "*.webhookSecret",
          "*.slackWebhookUrl",
          "*.slack_webhook_url"
        ],
        censor: "[REDACTED]"
      }
    }
  });

  app.addHook("onSend", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });

  try {
    await app.register(errorHandlerPlugin);
    await app.register(corsPlugin, { webOrigins: resolvedConfig.webOrigins });
    await app.register(multipartPlugin);
    await app.register(swaggerPlugin);
    await app.register(contextPlugin, {
      config: resolvedConfig,
      ...(options?.dbClient !== undefined ? { dbClient: options.dbClient } : {}),
      ...(options?.mlClient !== undefined ? { mlClient: options.mlClient } : {}),
      ...(options?.sampleDataPath !== undefined ? { sampleDataPath: options.sampleDataPath } : {}),
      ...(options?.labeler !== undefined ? { labeler: options.labeler } : {}),
      ...(options?.ranker !== undefined ? { ranker: options.ranker } : {}),
      ...(options?.webhookRegistry !== undefined
        ? { webhookRegistry: options.webhookRegistry }
        : {}),
      ...(options?.slackFetch !== undefined ? { slackFetch: options.slackFetch } : {}),
      ...(options?.llmClient !== undefined ? { llmClient: options.llmClient } : {}),
      ...(options?.agentSdkClient !== undefined ? { agentSdkClient: options.agentSdkClient } : {}),
      ...(options?.agentPromptsDir !== undefined
        ? { agentPromptsDir: options.agentPromptsDir }
        : {}),
      ...(options?.agentMaxIterations !== undefined
        ? { agentMaxIterations: options.agentMaxIterations }
        : {}),
      ...(options?.agentSessionStore !== undefined
        ? { agentSessionStore: options.agentSessionStore }
        : {}),
      ...(options?.githubConnector !== undefined
        ? { githubConnector: options.githubConnector }
        : {}),
      ...(options?.githubLive !== undefined ? { githubLive: options.githubLive } : {}),
      ...(options?.githubFetch !== undefined ? { githubFetch: options.githubFetch } : {}),
      ...(options?.triageGitHubClient !== undefined
        ? { triageGitHubClient: options.triageGitHubClient }
        : {})
    });

    app.get(
      "/health",
      {
        schema: {
          tags: ["health"],
          summary: "Root health check",
          response: {
            200: OPENAPI_HEALTH_RESPONSE_SCHEMA
          }
        }
      },
      async (_request, reply) => {
        return reply.status(200).send(createHealthPayload());
      }
    );

    await app.register(v1Routes, { prefix: "/api/v1" });
    await app.ready();
    return ok(app);
  } catch (cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return err(error);
  }
}
