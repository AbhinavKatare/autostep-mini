import { z } from "zod";
import { err, ok, type Result } from "./result.js";

const McpEnvSchema = z.object({
  MCP_SERVER_NAME: z.string().trim().min(1).default("autostep-mini-mcp"),
  MCP_SERVER_VERSION: z.string().trim().min(1).default("0.1.0"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_BASE_URL: z.string().trim().url().optional(),
  API_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(15_000)
});

export interface McpConfig {
  readonly serverName: string;
  readonly serverVersion: string;
  readonly apiBaseUrl: string;
  readonly apiTimeoutMs: number;
}

export function loadMcpConfig(rawEnv: NodeJS.ProcessEnv = process.env): Result<McpConfig, string> {
  const parsed = McpEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("; ");
    return err(`Invalid MCP configuration: ${details}`);
  }

  const data = parsed.data;
  const apiBaseUrl = (data.API_BASE_URL ?? `http://127.0.0.1:${data.API_PORT}`).replace(/\/+$/, "");

  return ok({
    serverName: data.MCP_SERVER_NAME,
    serverVersion: data.MCP_SERVER_VERSION,
    apiBaseUrl,
    apiTimeoutMs: data.API_TIMEOUT_MS
  });
}
