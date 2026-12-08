import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createAutostepApiClient } from "./api-client.js";
import { loadMcpConfig } from "./config.js";
import { err, ok, type Result } from "./result.js";
import { createAutostepMcpServer } from "./server.js";

async function connectStdio(
  server: ReturnType<typeof createAutostepMcpServer>
): Promise<Result<void, Error>> {
  try {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    return ok(undefined);
  } catch (cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return err(error);
  }
}

async function main(): Promise<void> {
  const configResult = loadMcpConfig(process.env);
  if (!configResult.ok) {
    process.stderr.write(`${configResult.error}\n`);
    process.exit(1);
  }

  const cfg = configResult.value;
  const apiClient = createAutostepApiClient({
    baseUrl: cfg.apiBaseUrl,
    timeoutMs: cfg.apiTimeoutMs
  });

  const server = createAutostepMcpServer({
    name: cfg.serverName,
    version: cfg.serverVersion,
    apiClient
  });

  const connection = await connectStdio(server);
  if (!connection.ok) {
    process.stderr.write(`Failed to connect MCP stdio transport: ${connection.error.message}\n`);
    process.exit(1);
  }

  process.stderr.write(
    `${cfg.serverName} v${cfg.serverVersion} connected (API: ${cfg.apiBaseUrl})\n`
  );
}

void main();
