import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { createTestDb } from "../db/repositories/__tests__/helpers.js";
import errorHandlerPlugin from "../plugins/error-handler.js";
import { buildServer } from "../server.js";

describe("Fastify API server foundation", () => {
  let dbClient: DatabaseClient;

  beforeEach(() => {
    dbClient = createTestDb();
  });

  afterEach(() => {
    dbClient.sqlite.close();
  });

  it("validates environment variables via loadConfig()", () => {
    const valid = loadConfig({
      NODE_ENV: "test",
      API_PORT: "4100",
      WEB_ORIGIN: "http://localhost:3000, http://127.0.0.1:3000",
      ML_SERVICE_URL: "http://127.0.0.1:8000/"
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.apiPort).toBe(4100);
      expect(valid.value.logLevel).toBe("silent");
      expect(valid.value.webOrigins).toEqual(["http://localhost:3000", "http://127.0.0.1:3000"]);
      expect(valid.value.mlServiceUrl).toBe("http://127.0.0.1:8000");
    }

    const invalid = loadConfig({
      NODE_ENV: "test",
      ML_SERVICE_URL: "not-a-valid-url"
    });
    expect(invalid.ok).toBe(false);
  });

  it("serves /api/v1/health, propagates x-request-id, and configures CORS + OpenAPI /docs", async () => {
    const cfgResult = loadConfig({ NODE_ENV: "test" });
    if (!cfgResult.ok) {
      throw new Error(cfgResult.error);
    }

    const serverResult = await buildServer({
      config: cfgResult.value,
      dbClient
    });
    if (!serverResult.ok) {
      throw serverResult.error;
    }
    const app = serverResult.value;

    try {
      // 1. /api/v1/health with incoming x-request-id
      const healthRes = await app.inject({
        method: "GET",
        url: "/api/v1/health",
        headers: { "x-request-id": "req_custom_123" }
      });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.headers["x-request-id"]).toBe("req_custom_123");
      expect(healthRes.json()).toMatchObject({
        status: "ok",
        service: "api",
        version: "v1"
      });

      // 2. Generated x-request-id when omitted
      const generatedIdRes = await app.inject({
        method: "GET",
        url: "/api/v1/health"
      });
      expect(generatedIdRes.statusCode).toBe(200);
      expect(String(generatedIdRes.headers["x-request-id"])).toMatch(/^req_/);

      // 3. CORS allow-origin for web app vs unknown origin
      const allowedCors = await app.inject({
        method: "GET",
        url: "/api/v1/health",
        headers: { origin: "http://localhost:3000" }
      });
      expect(allowedCors.headers["access-control-allow-origin"]).toBe("http://localhost:3000");

      const blockedCors = await app.inject({
        method: "GET",
        url: "/api/v1/health",
        headers: { origin: "https://untrusted.example.com" }
      });
      expect(blockedCors.headers["access-control-allow-origin"]).toBeUndefined();

      // 4. 404 returns { error: { code, message } }
      const notFound = await app.inject({
        method: "GET",
        url: "/api/v1/missing"
      });
      expect(notFound.statusCode).toBe(404);
      expect(notFound.json()).toEqual({
        error: {
          code: "NOT_FOUND",
          message: "Route GET /api/v1/missing not found"
        }
      });

      // 5. OpenAPI JSON & Swagger UI at /docs
      const openApiJson = await app.inject({
        method: "GET",
        url: "/docs/json"
      });
      expect(openApiJson.statusCode).toBe(200);
      const spec = openApiJson.json() as {
        readonly openapi: string;
        readonly paths: Record<string, unknown>;
      };
      expect(spec.openapi).toBe("3.0.3");
      expect("/api/v1/health" in spec.paths).toBe(true);

      const docsHtml = await app.inject({
        method: "GET",
        url: "/docs"
      });
      expect([200, 302]).toContain(docsHtml.statusCode);
    } finally {
      await app.close();
    }
  });

  it("formats ZodError and unhandled 500 errors into { error: { code, message } }", async () => {
    const app = Fastify({ logger: false });
    await app.register(errorHandlerPlugin);

    const BodySchema = z.object({ count: z.number().int().positive() });

    app.post("/validate", async (request) => {
      return BodySchema.parse(request.body);
    });

    app.get("/boom", async () => {
      throw new Error("Sensitive internal failure");
    });

    await app.ready();

    try {
      const badReq = await app.inject({
        method: "POST",
        url: "/validate",
        payload: { count: -5 }
      });
      expect(badReq.statusCode).toBe(400);
      expect(badReq.json().error.code).toBe("VALIDATION_ERROR");

      const boomRes = await app.inject({
        method: "GET",
        url: "/boom"
      });
      expect(boomRes.statusCode).toBe(500);
      expect(boomRes.json()).toEqual({
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal server error"
        }
      });
    } finally {
      await app.close();
    }
  });
});
