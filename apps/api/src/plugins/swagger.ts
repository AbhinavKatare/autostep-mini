import fastifySwagger from "@fastify/swagger";
import fastifySwaggerUi from "@fastify/swagger-ui";
import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { OPENAPI_ERROR_RESPONSE_SCHEMA } from "../errors.js";

async function swaggerPlugin(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    openapi: {
      openapi: "3.0.3",
      info: {
        title: "Autostep Mini API",
        description: "HTTP API for Autostep Mini workflow discovery, clustering, and automation.",
        version: "0.1.0"
      },
      tags: [
        { name: "health", description: "Service liveness and readiness endpoints" },
        { name: "activities", description: "Work-activity import and query endpoints" },
        {
          name: "analysis",
          description: "Background embedding, clustering, labeling, and ranking pipeline"
        },
        {
          name: "opportunities",
          description: "Ranked automation opportunities and score breakdowns"
        },
        {
          name: "webhooks",
          description: "Authenticated webhook ingestion and async automation dispatch feed"
        },
        {
          name: "roi",
          description: "Before/after automation ROI summaries and weekly time-series"
        },
        {
          name: "dev",
          description: "Development-only demo data simulation utilities"
        }
      ],
      components: {
        schemas: {
          ErrorResponse: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    }
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: "/docs",
    uiConfig: {
      docExpansion: "list",
      deepLinking: false
    }
  });
}

export default fp(swaggerPlugin, {
  name: "autostep-swagger"
});
