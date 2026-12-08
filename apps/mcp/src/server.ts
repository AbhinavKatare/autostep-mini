import { executeSharedTool, EXPLICIT_WRITE_TOOL_NAME, SHARED_TOOLS } from "@autostep-mini/tools";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { AutostepApiClient } from "./api-client.js";

export interface CreateMcpServerOptions {
  readonly name: string;
  readonly version: string;
  readonly apiClient: AutostepApiClient;
}

function toMcpResult(outcome: Awaited<ReturnType<typeof executeSharedTool>>): CallToolResult {
  return {
    ...(outcome.isError ? { isError: true } : {}),
    content: [
      { type: "text", text: outcome.summary },
      { type: "text", text: JSON.stringify(outcome.data) }
    ]
  };
}

export function createAutostepMcpServer(options: CreateMcpServerOptions): McpServer {
  const server = new McpServer({
    name: options.name,
    version: options.version
  });

  for (const tool of SHARED_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputShape,
        annotations: {
          readOnlyHint: tool.annotations.readOnlyHint,
          destructiveHint: tool.annotations.destructiveHint,
          ...(tool.annotations.idempotentHint !== undefined
            ? { idempotentHint: tool.annotations.idempotentHint }
            : {}),
          ...(tool.annotations.openWorldHint !== undefined
            ? { openWorldHint: tool.annotations.openWorldHint }
            : {})
        }
      },
      async (args: Record<string, unknown>) => {
        if (!tool.annotations.readOnlyHint && tool.name !== EXPLICIT_WRITE_TOOL_NAME) {
          return toMcpResult({
            isError: true,
            summary: `Tool "${tool.name}" is blocked by MCP read-only enforcement policy.`,
            data: { error: { tool: tool.name, kind: "forbidden" } }
          });
        }
        const outcome = await executeSharedTool(tool.name, args, options.apiClient, {
          allowWriteTools: tool.name === EXPLICIT_WRITE_TOOL_NAME
        });
        return toMcpResult(outcome);
      }
    );
  }

  return server;
}
