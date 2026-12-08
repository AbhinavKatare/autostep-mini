# Autostep Mini MCP Server (`@autostep-mini/mcp`)

Stdio Model Context Protocol server exposing Autostep Mini discovery, ROI, similarity search, and webhook audit tools over the Fastify HTTP API (`/api/v1`).

## Tools

| Tool                                                              | Description                                                                          |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `find_automation_candidates({ team?, limit? })`                   | Lists ranked workflow automation candidates with optional team filter and limit      |
| `get_opportunity_details({ opportunity_id })`                     | Inspects full opportunity details, score breakdown, rationale, and sample activities |
| `estimate_savings({ opportunity_id, hourly_rate?, efficiency? })` | Computes what-if time and dollar savings + ROI multiple                              |
| `get_roi_report({ cluster_id? })`                                 | Returns cluster weekly before/after time-series or portfolio ROI summary             |
| `search_similar_tasks({ query, limit? })`                         | Cosine-similarity search over stored activity embeddings                             |
| `list_recent_webhook_events({ limit? })`                          | Lists recent incoming webhook events and dispatch results                            |

## Prerequisites

Build `@autostep-mini/mcp` and start the API server (`pnpm dev` or `pnpm --filter @autostep-mini/api dev`):

```bash
pnpm --filter @autostep-mini/mcp build
```

## Register in Claude Desktop

Add this entry to your Claude Desktop config (`%APPDATA%\Claude\claude_desktop_config.json` on Windows or `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS):

```json
{
  "mcpServers": {
    "autostep-mini": {
      "command": "node",
      "args": ["D:/Company codes/autostep mini/apps/mcp/dist/index.js"],
      "env": {
        "API_BASE_URL": "http://127.0.0.1:4000"
      }
    }
  }
}
```

## Testing with MCP Inspector

Run the official MCP Inspector CLI against the built stdio server:

```bash
npx @modelcontextprotocol/inspector --cli node apps/mcp/dist/index.js --method tools/list
```

Or launch the interactive Inspector UI:

```bash
npx @modelcontextprotocol/inspector node apps/mcp/dist/index.js
```
