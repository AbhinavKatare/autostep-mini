import type { FastifyInstance, FastifyReply } from "fastify";
import { countGitHubActivitiesByKind } from "../../db/repositories/activities.repo.js";
import { listWebhookEvents } from "../../db/repositories/webhook-events.repo.js";
import { formatErrorEnvelope, OPENAPI_ERROR_RESPONSE_SCHEMA } from "../../errors.js";
import { getRecordedModeStatus } from "../../services/demo-recorded.js";

const SLACK_TEST_TIMEOUT_MS = 10_000;

interface SlackTestOutcome {
  readonly ok: boolean;
  readonly status?: number;
  readonly message?: string;
}

function readWebhookEventName(result: unknown): string | null {
  if (typeof result !== "object" || result === null) {
    return null;
  }
  const event = (result as { readonly event?: unknown }).event;
  return typeof event === "string" ? event : null;
}

async function postSlackTest(
  fetchImpl: typeof fetch,
  webhookUrl: string
): Promise<SlackTestOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SLACK_TEST_TIMEOUT_MS);

  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "Autostep test message — Slack notifications are connected."
      }),
      signal: controller.signal
    });
    return { ok: response.ok, status: response.status };
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return { ok: false, message };
  } finally {
    clearTimeout(timer);
  }
}

function describeSlackFailure(outcome: SlackTestOutcome): string {
  if (outcome.message !== undefined && /abort/i.test(outcome.message)) {
    return "Slack did not respond within 10 seconds. Check that the webhook URL is reachable and try again.";
  }
  if (outcome.status === 404) {
    return "Slack webhook was not found. The webhook may have been revoked; generate a new URL and update SLACK_WEBHOOK_URL.";
  }
  if (outcome.status === 400 || outcome.status === 410) {
    return "Slack rejected the webhook. The channel may have been deleted or the webhook regenerated; update SLACK_WEBHOOK_URL.";
  }
  if (outcome.status !== undefined) {
    return `Slack returned HTTP ${outcome.status}. Check the webhook URL and channel permissions, then try again.`;
  }
  return "Could not reach Slack. Check network connectivity and that SLACK_WEBHOOK_URL is a valid Slack webhook URL.";
}

export default async function settingsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/status",
    {
      schema: {
        tags: ["settings"],
        summary:
          "Connector, webhook, Slack, LLM, and DRY_RUN status without exposing secret values",
        response: {
          200: {
            type: "object" as const,
            required: ["github", "webhook", "slack", "llm", "dry_run", "demo"],
            additionalProperties: false,
            properties: {
              github: { type: "object" as const, additionalProperties: true },
              webhook: { type: "object" as const, additionalProperties: true },
              slack: { type: "object" as const, additionalProperties: true },
              llm: { type: "object" as const, additionalProperties: true },
              dry_run: { type: "boolean" as const },
              demo: { type: "object" as const, additionalProperties: true }
            }
          },
          500: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (_request, reply) => {
      const githubRes = app.githubConnector.getStatus();
      if (!githubRes.ok) {
        return reply
          .status(500)
          .send(formatErrorEnvelope("INTERNAL_ERROR", githubRes.error.message));
      }

      const countsRes = countGitHubActivitiesByKind(app.db);
      if (!countsRes.ok) {
        return reply.status(500).send(formatErrorEnvelope("INTERNAL_ERROR", countsRes.error.message));
      }

      const eventsRes = listWebhookEvents(app.db, { limit: 1 });
      if (!eventsRes.ok) {
        return reply.status(500).send(formatErrorEnvelope("INTERNAL_ERROR", eventsRes.error.message));
      }

      const latestEvent = eventsRes.value[0];
      const lastCall = app.llmClient.getLastCall?.() ?? null;

      return reply.status(200).send({
        github: {
          ...githubRes.value,
          item_counts: countsRes.value
        },
        webhook: {
          secret_configured: app.config.webhookSecret !== undefined,
          github_secret_configured: app.config.githubWebhookSecret !== undefined,
          last_delivery:
            latestEvent !== undefined
              ? {
                  id: latestEvent.id,
                  source: latestEvent.source,
                  received_at: latestEvent.processedAt,
                  signature_valid: latestEvent.signatureValid,
                  processed: latestEvent.processedAt !== null && latestEvent.result !== null,
                  event: readWebhookEventName(latestEvent.result)
                }
              : null
        },
        slack: {
          configured: app.config.slackWebhookUrl !== undefined
        },
        llm: {
          configured: app.llmClient.isConfigured,
          model: app.config.groqModel,
          last_call: lastCall !== null ? { ok: lastCall.ok, at: lastCall.at } : null
        },
        dry_run: app.config.dryRun ?? false,
        demo: {
          ...getRecordedModeStatus(),
          fallback_enabled: app.config.demoRecordedFallback
        }
      });
    }
  );

  app.post(
    "/slack/test",
    {
      schema: {
        tags: ["settings"],
        summary: "Send a test message to the configured Slack webhook",
        response: {
          200: {
            type: "object" as const,
            required: ["sent", "message"],
            additionalProperties: false,
            properties: {
              sent: { type: "boolean" as const },
              message: { type: "string" as const }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          502: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply): Promise<FastifyReply> => {
      const webhookUrl = app.config.slackWebhookUrl;
      if (webhookUrl === undefined) {
        return reply
          .status(400)
          .send(
            formatErrorEnvelope(
              "SLACK_NOT_CONFIGURED",
              "SLACK_WEBHOOK_URL is not configured. Add a Slack incoming webhook URL to .env and restart the API."
            )
          );
      }

      const outcome = await postSlackTest(app.slackFetch, webhookUrl);
      if (!outcome.ok) {
        request.log.warn(
          { status: outcome.status ?? null, timedOut: /abort/i.test(outcome.message ?? "") },
          "Slack test message failed"
        );
        return reply
          .status(502)
          .send(formatErrorEnvelope("SLACK_TEST_FAILED", describeSlackFailure(outcome)));
      }

      request.log.info("Slack test message delivered");
      return reply.status(200).send({
        sent: true,
        message: "Test message sent to Slack."
      });
    }
  );
}
