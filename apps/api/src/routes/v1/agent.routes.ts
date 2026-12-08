import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { formatErrorEnvelope, OPENAPI_ERROR_RESPONSE_SCHEMA } from "../../errors.js";
import type { AgentSseEvent } from "../../services/agent-chat.js";

const AgentChatBodySchema = z.object({
  message: z.string().trim().min(1, "message is required").max(8000),
  session_id: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._:-]{1,128}$/, "session_id must be 1-128 safe characters")
    .optional()
});

function writeSseEvent(stream: PassThrough, event: AgentSseEvent): void {
  if (stream.writableEnded || stream.destroyed) {
    return;
  }
  stream.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

export default async function agentRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/chat",
    {
      schema: {
        tags: ["agent"],
        summary: "Chat with the Automation Analyst agent over SSE with shared tool calls",
        body: {
          type: "object",
          required: ["message"],
          additionalProperties: false,
          properties: {
            message: { type: "string", minLength: 1, maxLength: 8000 },
            session_id: { type: "string", minLength: 1, maxLength: 128 }
          }
        },
        response: {
          200: {
            description:
              "Server-Sent Events stream emitting text_delta, tool_call_started, tool_call_result, done, and error events.",
            type: "string"
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          503: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedBody = AgentChatBodySchema.safeParse(request.body);
      if (!parsedBody.success) {
        const message = parsedBody.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      if (!app.agentChat.isConfigured) {
        return reply
          .status(503)
          .send(
            formatErrorEnvelope("LLM_UNAVAILABLE", "GROQ_API_KEY is not configured for agent chat")
          );
      }

      const sessionId = parsedBody.data.session_id ?? `sess_${randomUUID()}`;
      const stream = new PassThrough();
      const abortController = new AbortController();

      reply.raw.on("close", () => {
        if (!reply.raw.writableEnded) {
          abortController.abort();
        }
      });

      let emittedError = false;
      void app.agentChat
        .runChat({
          message: parsedBody.data.message,
          sessionId,
          signal: abortController.signal,
          onEvent: (event) => {
            if (event.type === "error") {
              emittedError = true;
            }
            writeSseEvent(stream, event);
          }
        })
        .then((res) => {
          if (!res.ok && !emittedError) {
            writeSseEvent(stream, {
              type: "error",
              code: "AGENT_ERROR",
              message: res.error.message
            });
          }
        })
        .catch((cause: unknown) => {
          const message = cause instanceof Error ? cause.message : String(cause);
          request.log.error({ err: cause, sessionId }, "Unhandled agent chat stream failure");
          if (!emittedError) {
            writeSseEvent(stream, {
              type: "error",
              code: "INTERNAL_ERROR",
              message
            });
          }
        })
        .finally(() => {
          if (!stream.writableEnded && !stream.destroyed) {
            stream.end();
          }
        });

      return reply
        .code(200)
        .header("Content-Type", "text/event-stream; charset=utf-8")
        .header("Cache-Control", "no-cache, no-transform")
        .header("Connection", "keep-alive")
        .header("X-Accel-Buffering", "no")
        .header("X-Session-Id", sessionId)
        .send(stream);
    }
  );
}
