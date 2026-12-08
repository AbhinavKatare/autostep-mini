import fastifyCors from "@fastify/cors";
import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";

export interface CorsPluginOptions {
  readonly webOrigins: readonly string[];
}

async function corsPlugin(app: FastifyInstance, options: CorsPluginOptions): Promise<void> {
  const allowedOrigins = new Set(options.webOrigins);

  await app.register(fastifyCors, {
    origin: (origin, callback) => {
      // Allow server-to-server / CLI requests with no Origin header as well as configured web origins
      if (origin === undefined || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Request-Id",
      "X-Signature",
      "X-Timestamp",
      "X-Webhook-Timestamp",
      "X-Webhook-Signature"
    ],
    exposedHeaders: ["X-Request-Id", "X-Session-Id"],
    credentials: true
  });
}

export default fp(corsPlugin, {
  name: "autostep-cors"
});
