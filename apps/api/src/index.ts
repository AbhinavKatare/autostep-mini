import type { FastifyInstance } from "fastify";
import { loadConfig } from "./config.js";
import { err, ok, type Result } from "./result.js";
import { buildServer } from "./server.js";

async function listenOnPort(app: FastifyInstance, port: number): Promise<Result<string, Error>> {
  try {
    const address = await app.listen({ host: "0.0.0.0", port });
    return ok(address);
  } catch (cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return err(error);
  }
}

async function main(): Promise<void> {
  const configResult = loadConfig();
  if (!configResult.ok) {
    process.stderr.write(`${configResult.error}\n`);
    process.exit(1);
  }

  const serverResult = await buildServer({ config: configResult.value });
  if (!serverResult.ok) {
    process.stderr.write(`Failed to initialize API server: ${serverResult.error.message}\n`);
    process.exit(1);
  }

  const app = serverResult.value;
  const listenResult = await listenOnPort(app, configResult.value.apiPort);
  if (!listenResult.ok) {
    app.log.error({ err: listenResult.error }, "Failed to start API server");
    process.exit(1);
  }
}

void main();
