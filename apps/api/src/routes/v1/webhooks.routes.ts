import type { WebhookEventsResponse } from "@autostep-mini/tools";
import type { IncomingMessage } from "node:http";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { WebhookEvent } from "../../db/models.js";
import {
  insertWebhookEvent,
  listWebhookEvents,
  recordGitHubWebhookDeliveryTransactional
} from "../../db/repositories/webhook-events.repo.js";
import {
  formatErrorEnvelope,
  OPENAPI_ERROR_RESPONSE_SCHEMA,
  repoErrorToAppError,
  type AppError
} from "../../errors.js";
import {
  createWebhookProcessor,
  type AutomationHandlerRegistry
} from "../../services/webhook-processor.js";
import {
  verifyGitHubWebhookSignature,
  verifyWebhookRequest,
  WEBHOOK_SOURCES,
  WebhookSourceSchema
} from "../../services/webhook-security.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

const rawBodyByRequest = new WeakMap<IncomingMessage, Buffer>();

const EVENT_FILTER_SOURCES = [...WEBHOOK_SOURCES, "github"] as const;

const EventsQuerySchema = z.object({
  source: z.enum(EVENT_FILTER_SOURCES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

function readSingleHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value[0];
  }
  return undefined;
}

export function serializeWebhookEvent(event: WebhookEvent): WebhookEventsResponse["items"][number] {
  return {
    id: event.id,
    source: event.source,
    payload: event.payload,
    signature_valid: event.signatureValid,
    processed_at: event.processedAt,
    result: event.result
  };
}

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

const OPENAPI_WEBHOOK_EVENT_SCHEMA = {
  type: "object" as const,
  required: ["id", "source", "payload", "signature_valid", "processed_at", "result"],
  additionalProperties: false,
  properties: {
    id: { type: "integer" as const },
    source: { type: "string" as const },
    payload: {},
    signature_valid: { type: "boolean" as const },
    processed_at: { type: "string" as const, nullable: true },
    result: { nullable: true }
  }
};

export interface WebhooksRoutesOptions {
  readonly handlerRegistry?: AutomationHandlerRegistry;
}

export default async function webhooksRoutes(app: FastifyInstance): Promise<void> {
  // Capture exact raw request bytes for HMAC-SHA256 verification without altering JSON parsing elsewhere
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
    request.rawBody = rawBuf;
    rawBodyByRequest.set(request.raw, rawBuf);
    if (rawBuf.length === 0) {
      done(null, {});
      return;
    }
    try {
      const parsed: unknown = JSON.parse(rawBuf.toString("utf8"));
      done(null, parsed);
    } catch (cause: unknown) {
      const error = new Error(
        cause instanceof Error ? `Invalid JSON payload: ${cause.message}` : "Invalid JSON payload"
      ) as Error & { statusCode?: number };
      error.statusCode = 400;
      done(error);
    }
  });

  app.get(
    "/events",
    {
      schema: {
        tags: ["webhooks"],
        summary: "List recorded webhook events for the UI activity feed",
        response: {
          200: {
            type: "object" as const,
            required: ["items", "total"],
            additionalProperties: false,
            properties: {
              items: { type: "array" as const, items: OPENAPI_WEBHOOK_EVENT_SCHEMA },
              total: { type: "integer" as const, minimum: 0 }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = EventsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const details = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", details));
      }

      const eventsRes = listWebhookEvents(app.db, {
        limit: parsedQuery.data.limit,
        ...(parsedQuery.data.source !== undefined ? { source: parsedQuery.data.source } : {})
      });
      if (!eventsRes.ok) {
        return sendAppError(reply, repoErrorToAppError(eventsRes.error));
      }

      return reply.status(200).send({
        items: eventsRes.value.map(serializeWebhookEvent),
        total: eventsRes.value.length
      });
    }
  );

  app.post(
    "/github",
    {
      schema: {
        tags: ["webhooks"],
        summary: "Ingest an authenticated GitHub webhook delivery and process asynchronously",
        response: {
          202: {
            type: "object" as const,
            required: [
              "accepted",
              "duplicate",
              "event_id",
              "duplicate_of_event_id",
              "source",
              "event",
              "delivery_id",
              "signature_valid"
            ],
            additionalProperties: false,
            properties: {
              accepted: { type: "boolean" as const },
              duplicate: { type: "boolean" as const },
              event_id: { type: "integer" as const },
              duplicate_of_event_id: { type: "integer" as const, nullable: true },
              source: { type: "string" as const, enum: ["github"] },
              event: { type: "string" as const },
              delivery_id: { type: "string" as const },
              signature_valid: { type: "boolean" as const }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          401: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const rawBody =
        request.rawBody ??
        rawBodyByRequest.get(request.raw) ??
        Buffer.from(JSON.stringify(request.body ?? {}), "utf8");

      const signatureHeader = readSingleHeader(request.headers["x-hub-signature-256"]);
      const deliveryIdRaw = readSingleHeader(request.headers["x-github-delivery"]);
      const eventTypeRaw = readSingleHeader(request.headers["x-github-event"]);
      const deliveryId = deliveryIdRaw?.trim() ?? "";
      const eventType = eventTypeRaw?.trim() ?? "";

      const verification = verifyGitHubWebhookSignature({
        rawBody,
        ...(signatureHeader !== undefined ? { signatureHeader } : {}),
        ...(app.config.githubWebhookSecret !== undefined
          ? { secret: app.config.githubWebhookSecret }
          : {})
      });

      if (!verification.ok) {
        const loggedInvalid = insertWebhookEvent(app.db, {
          source: "github",
          deliveryId: deliveryId.length > 0 ? deliveryId : null,
          payload: request.body ?? {},
          signatureValid: false,
          processedAt: new Date().toISOString(),
          result: {
            status: "rejected",
            reason: verification.error.reason,
            message: verification.error.message,
            event: eventType.length > 0 ? eventType : null,
            delivery_id: deliveryId.length > 0 ? deliveryId : null
          }
        });
        if (!loggedInvalid.ok) {
          request.log.error(
            { err: loggedInvalid.error },
            "Failed recording rejected GitHub webhook event"
          );
        }

        request.log.warn(
          {
            source: "github",
            reason: verification.error.reason,
            deliveryId: deliveryId || null,
            eventType: eventType || null
          },
          "Rejected incoming GitHub webhook delivery"
        );
        return reply
          .status(401)
          .send(formatErrorEnvelope("UNAUTHORIZED", verification.error.message));
      }

      if (deliveryId.length === 0 || eventType.length === 0) {
        const message =
          deliveryId.length === 0
            ? "Missing required X-GitHub-Delivery header"
            : "Missing required X-GitHub-Event header";
        insertWebhookEvent(app.db, {
          source: "github",
          deliveryId: deliveryId.length > 0 ? deliveryId : null,
          payload: request.body ?? {},
          signatureValid: true,
          processedAt: new Date().toISOString(),
          result: {
            status: "rejected",
            reason: "missing_headers",
            message,
            event: eventType.length > 0 ? eventType : null,
            delivery_id: deliveryId.length > 0 ? deliveryId : null
          }
        });
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const recorded = recordGitHubWebhookDeliveryTransactional(app.db, {
        deliveryId,
        eventType,
        payload: request.body ?? {}
      });
      if (!recorded.ok) {
        return sendAppError(reply, repoErrorToAppError(recorded.error));
      }

      const { event: savedEvent, duplicateOfEventId } = recorded.value;
      if (duplicateOfEventId !== null) {
        request.log.info(
          { source: "github", deliveryId, eventType, duplicateOfEventId, eventId: savedEvent.id },
          "Ignored duplicate GitHub webhook delivery"
        );
        return reply.status(202).send({
          accepted: true,
          duplicate: true,
          event_id: savedEvent.id,
          duplicate_of_event_id: duplicateOfEventId,
          source: "github",
          event: eventType,
          delivery_id: deliveryId,
          signature_valid: true
        });
      }

      app.webhookProcessor.enqueue(savedEvent, { githubEventType: eventType });

      return reply.status(202).send({
        accepted: true,
        duplicate: false,
        event_id: savedEvent.id,
        duplicate_of_event_id: null,
        source: "github",
        event: eventType,
        delivery_id: deliveryId,
        signature_valid: true
      });
    }
  );

  app.post(
    "/:source",
    {
      schema: {
        tags: ["webhooks"],
        summary: "Ingest an authenticated webhook event and dispatch asynchronously",
        params: {
          type: "object",
          required: ["source"],
          properties: {
            source: { type: "string", enum: [...WEBHOOK_SOURCES] }
          }
        },
        response: {
          202: {
            type: "object" as const,
            required: ["accepted", "event_id", "source", "signature_valid"],
            additionalProperties: false,
            properties: {
              accepted: { type: "boolean" as const },
              event_id: { type: "integer" as const },
              source: { type: "string" as const },
              signature_valid: { type: "boolean" as const }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          401: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const sourceParam = (request.params as { readonly source?: unknown }).source;
      const parsedSource = WebhookSourceSchema.safeParse(sourceParam);
      if (!parsedSource.success) {
        return reply
          .status(400)
          .send(
            formatErrorEnvelope(
              "VALIDATION_ERROR",
              `Unsupported webhook source; expected one of: ${WEBHOOK_SOURCES.join(", ")}`
            )
          );
      }

      const source = parsedSource.data;
      const rawBody =
        rawBodyByRequest.get(request.raw) ??
        Buffer.from(JSON.stringify(request.body ?? {}), "utf8");

      const signatureHeader =
        readSingleHeader(request.headers["x-signature"]) ??
        readSingleHeader(request.headers["x-slack-signature"]);
      const timestampHeader =
        readSingleHeader(request.headers["x-timestamp"]) ??
        readSingleHeader(request.headers["x-webhook-timestamp"]) ??
        readSingleHeader(request.headers["x-slack-request-timestamp"]);

      const verification = verifyWebhookRequest({
        source,
        rawBody,
        ...(signatureHeader !== undefined ? { signatureHeader } : {}),
        ...(timestampHeader !== undefined ? { timestampHeader } : {}),
        ...(app.config.webhookSecret !== undefined ? { secret: app.config.webhookSecret } : {})
      });

      if (!verification.ok) {
        const loggedInvalid = insertWebhookEvent(app.db, {
          source,
          payload: request.body ?? {},
          signatureValid: false,
          processedAt: new Date().toISOString(),
          result: {
            status: "rejected",
            reason: verification.error.reason,
            message: verification.error.message
          }
        });
        if (!loggedInvalid.ok) {
          request.log.error(
            { err: loggedInvalid.error },
            "Failed recording rejected webhook event"
          );
        }

        request.log.warn(
          { source, reason: verification.error.reason },
          "Rejected incoming webhook event"
        );
        return reply
          .status(401)
          .send(formatErrorEnvelope("UNAUTHORIZED", verification.error.message));
      }

      const loggedValid = insertWebhookEvent(app.db, {
        source,
        payload: request.body ?? {},
        signatureValid: true,
        processedAt: null,
        result: null
      });
      if (!loggedValid.ok) {
        return sendAppError(reply, repoErrorToAppError(loggedValid.error));
      }

      app.webhookProcessor.enqueue(loggedValid.value);

      return reply.status(202).send({
        accepted: true,
        event_id: loggedValid.value.id,
        source,
        signature_valid: true
      });
    }
  );
}

export { createWebhookProcessor };
