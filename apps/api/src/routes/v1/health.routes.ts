import type { FastifyInstance } from "fastify";
import { z } from "zod";

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("api"),
  version: z.literal("v1"),
  timestamp: z.string().datetime()
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const OPENAPI_HEALTH_RESPONSE_SCHEMA = {
  type: "object",
  required: ["status", "service", "version", "timestamp"],
  additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["ok"] },
    service: { type: "string", enum: ["api"] },
    version: { type: "string", enum: ["v1"] },
    timestamp: { type: "string", format: "date-time" }
  }
} as const;

export function createHealthPayload(): HealthResponse {
  return {
    status: "ok",
    service: "api",
    version: "v1",
    timestamp: new Date().toISOString()
  };
}

export default async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/health",
    {
      schema: {
        tags: ["health"],
        summary: "API v1 health check",
        description: "Returns service status and current UTC timestamp.",
        response: {
          200: OPENAPI_HEALTH_RESPONSE_SCHEMA
        }
      }
    },
    async (_request, reply) => {
      return reply.status(200).send(createHealthPayload());
    }
  );
}
