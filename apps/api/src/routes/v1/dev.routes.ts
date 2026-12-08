import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import {
  activities,
  analysisRuns,
  automationRuns,
  automations,
  clusters,
  leads,
  opportunities,
  roiSnapshots,
  webhookEvents
} from "../../db/schema.js";
import { formatErrorEnvelope, OPENAPI_ERROR_RESPONSE_SCHEMA, type AppError } from "../../errors.js";
import { loadSampleActivitiesFromFile } from "../../services/activity-import.js";
import { simulateAfterDataForCluster } from "../../services/roi-simulator.js";
import { serializeClusterRoiReport } from "./roi.routes.js";

const SimulateBodySchema = z
  .object({
    cluster_id: z.coerce.number().int().positive().optional(),
    weeks: z.coerce.number().int().min(1).max(12).default(4),
    residual_ratio: z.coerce.number().min(0).max(0.5).default(0.15)
  })
  .optional();

const ResetDemoBodySchema = z
  .object({
    seed_sample: z.boolean().default(true)
  })
  .optional();

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

export default async function devRoutes(app: FastifyInstance): Promise<void> {
  // Drop simulate-after-data completely outside NODE_ENV=development and label responses illustrative.
  if (app.config.nodeEnv === "development") {
    app.post(
      "/simulate-after-data",
      {
        schema: {
          tags: ["dev"],
          summary:
            "Illustrative dev-only simulator: generates synthetic post-automation logs for local testing",
          response: {
            200: {
              type: "object" as const,
              required: [
                "illustrative",
                "data_source",
                "warning",
                "cluster_id",
                "automation_id",
                "deployed_at",
                "weeks_simulated",
                "simulated_activities_inserted",
                "simulated_webhook_runs_inserted",
                "roi"
              ],
              additionalProperties: false,
              properties: {
                illustrative: { type: "boolean" as const },
                data_source: { type: "string" as const, enum: ["illustrative"] },
                warning: { type: "string" as const },
                cluster_id: { type: "integer" as const },
                automation_id: { type: "integer" as const },
                deployed_at: { type: "string" as const },
                weeks_simulated: { type: "integer" as const },
                simulated_activities_inserted: { type: "integer" as const },
                simulated_webhook_runs_inserted: { type: "integer" as const },
                roi: { type: "object" as const, additionalProperties: true }
              }
            },
            400: OPENAPI_ERROR_RESPONSE_SCHEMA
          }
        }
      },
      async (request, reply) => {
        const rawBody = request.body === null ? undefined : request.body;
        const parsedBody = SimulateBodySchema.safeParse(rawBody);
        if (!parsedBody.success) {
          const message = parsedBody.error.issues
            .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
            .join("; ");
          return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
        }

        const body = parsedBody.data;
        const simRes = simulateAfterDataForCluster(
          app.db,
          {
            ...(body?.cluster_id !== undefined ? { clusterId: body.cluster_id } : {}),
            ...(body?.weeks !== undefined ? { weeks: body.weeks } : {}),
            ...(body?.residual_ratio !== undefined ? { residualRatio: body.residual_ratio } : {})
          },
          app.config.roi
        );
        if (!simRes.ok) {
          return sendAppError(reply, simRes.error);
        }

        const r = simRes.value;
        return reply.status(200).send({
          illustrative: true,
          data_source: "illustrative",
          warning:
            "Illustrative synthetic data (NODE_ENV=development only), not measured production data.",
          cluster_id: r.clusterId,
          automation_id: r.automationId,
          deployed_at: r.deployedAt,
          weeks_simulated: r.weeksSimulated,
          simulated_activities_inserted: r.simulatedActivitiesInserted,
          simulated_webhook_runs_inserted: r.simulatedWebhookRunsInserted,
          roi: serializeClusterRoiReport(r.roiReport)
        });
      }
    );
  }

  app.post(
    "/reset-demo",
    {
      schema: {
        tags: ["dev"],
        summary:
          "Reset demo tables cleanly and optionally re-seed raw sample activities (dev only)",
        response: {
          200: {
            type: "object" as const,
            required: ["cleared", "seeded", "activities_inserted"],
            additionalProperties: false,
            properties: {
              cleared: { type: "boolean" as const },
              seeded: { type: "boolean" as const },
              activities_inserted: { type: "integer" as const }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          403: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      if (app.config.nodeEnv === "production") {
        return reply
          .status(403)
          .send(formatErrorEnvelope("FORBIDDEN", "Demo reset endpoint is disabled in production"));
      }

      const rawBody = request.body === null ? undefined : request.body;
      const parsedBody = ResetDemoBodySchema.safeParse(rawBody);
      if (!parsedBody.success) {
        const message = parsedBody.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const seedSample = parsedBody.data?.seed_sample ?? true;

      app.db.transaction((tx) => {
        tx.delete(automationRuns).run();
        tx.delete(webhookEvents).run();
        tx.delete(leads).run();
        tx.delete(automations).run();
        tx.delete(roiSnapshots).run();
        tx.delete(opportunities).run();
        tx.delete(activities).run();
        tx.delete(clusters).run();
        tx.delete(analysisRuns).run();
      });

      let activitiesInserted = 0;
      if (seedSample) {
        const seedRes = await loadSampleActivitiesFromFile(app.db, app.sampleDataPath);
        if (!seedRes.ok) {
          return sendAppError(reply, seedRes.error);
        }
        activitiesInserted = seedRes.value.inserted;
      }

      return reply.status(200).send({
        cleared: true,
        seeded: seedSample,
        activities_inserted: activitiesInserted
      });
    }
  );
}
