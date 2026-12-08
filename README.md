# Autostep Mini

> **Status: Working Prototype** — Built as an end-to-end engineering prototype demonstrating workflow discovery, LLM-assisted triage, webhook automation execution, and before/after ROI measurement on a local single-node stack.

**Autostep Mini** closes the **find -> fix -> measure** loop for operational workflow automation: it ingests messy cross-tool work logs (Jira, Slack, Google Sheets, Email), embeds and clusters repetitive tasks into quantified automation opportunities, deploys real HMAC-verified webhook automations (such as Lead-to-CRM sync + Slack notifications) with a single click, and tracks realized hours saved, annualized dollar impact, and payback ROI over time.

---

## Screenshots & Walkthrough

> Replace these placeholders with captures recorded using [docs/DEMO.md](docs/DEMO.md).

| View                      | Preview                                                                | What It Shows                                                                       |
| ------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Overview & Pipeline**   | `![Overview Dashboard](docs/assets/overview-placeholder.png)`          | Weekly workload KPIs, one-click ML analysis progress, team savings breakdown        |
| **Ranked Opportunities**  | `![Opportunities Explorer](docs/assets/opportunities-placeholder.png)` | Ranked table with sparklines, ease dots, score breakdown drawer, and Deploy flow    |
| **Tool-Use Agent**        | `![Agent Chat](docs/assets/agent-placeholder.png)`                     | Streaming SSE analyst rendering collapsible tool-call step cards grounded in SQLite |
| **Live Webhook Activity** | `![Webhook Activity](docs/assets/activity-placeholder.png)`            | 3s polling audit feed, CRM leads table, and live test webhook trigger               |
| **Before / After ROI**    | `![ROI Analytics](docs/assets/roi-placeholder.png)`                    | Weekly trend with vertical deployment marker, before vs. after bars, ROI multiple   |

---

## Architecture

```mermaid
flowchart LR
    Web["Next.js Web UI (Port 3000)"] -->|REST + SSE| Api["Fastify TypeScript API (Port 4000)"]
    Web -->|Server Proxy HMAC Test| WebhookRoute["Next.js /api/demo/webhook"]
    WebhookRoute -->|POST X-Signature| Api

    Claude["Claude Desktop / MCP Inspector"] <-->|MCP stdio| Mcp["@autostep-mini/mcp"]
    Mcp -->|HTTP JSON| Api

    Api <-->|Shared Zod Schemas| Tools["@autostep-mini/tools"]
    Mcp <-->|Shared Zod Schemas| Tools

    Api <-->|SQL + Float32 Blobs| Db["SQLite (data/autostep.db)"]
    Api -->|HTTP Embed & Cluster| Ml["Python FastAPI ML Service (Port 8000)"]
    Api -->|Tool Use & Cluster Labeling| Groq["Groq API (groq-sdk)"]
    Api -->|Lead Notification| Slack["Slack Incoming Webhook"]
```

---

## Setup in 3 Commands

### Option A: Local Workspace (Node 22+ & Python 3.11+)

```bash
pnpm install
pnpm run setup
pnpm dev
```

Open **http://localhost:3000**, or run the full automated **find -> fix -> measure** demo seed script in a second terminal:

```bash
pnpm run demo
```

### Option B: Docker Compose (Single Command, Cached ML Model & Persistent SQLite Volume)

```bash
cp .env.example .env
docker compose up --build -d
pnpm run demo
```

`services/ml/Dockerfile` pre-downloads and caches `all-MiniLM-L6-v2` into `/app/.cache` at image build time, and `docker-compose.yml` persists SQLite in the `autostep_sqlite_data` volume.

### Workspace Scripts & Makefile

| Command (`pnpm run ...`) | Makefile          | Purpose                                                                                                      |
| ------------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm run setup`         | `make setup`      | Copy `.env`, create `services/ml/.venv`, install ML deps, build TypeScript packages, migrate SQLite          |
| `pnpm run seed`          | `make seed`       | Load 600 synthetic work-log activities into SQLite (via API if running, or direct SQLite)                    |
| `pnpm run demo`          | `make demo`       | Seed sample data -> run ML analysis -> deploy top cluster automation -> simulate 4 weeks after-data          |
| `pnpm run demo:reset`    | `make demo-reset` | Clear analysis, deployments, and ROI tables and re-seed messy activity logs (pass `-- --empty` for blank DB) |

---

## How the Discovery Pipeline Works

When **Run analysis** (`POST /api/v1/analysis/run`) starts, a background pipeline transitions an `analysis_runs` row through `queued -> running -> completed` (or `failed`):

1. **Embeddings (`POST /embed`)**: Reads un-embedded activities and batches `"${team} | ${tool_source} | ${title} — ${description}"` to the Python ML service (`sentence-transformers/all-MiniLM-L6-v2`, 384 dimensions, L2-normalized) and persists `Float32Array` blobs directly on `activities.embedding`.
2. **Clustering (`POST /cluster`)**: Runs cosine Agglomerative Clustering (`distance_threshold = 0.58`, `min_cluster_size = 15`) over the L2-normalized vectors, partitioning recurring patterns from ad-hoc one-offs (`noise`) and selecting up to 5 centroid-nearest representative tasks per cluster.
3. **LLM Labeling**: Sends each cluster's summary metrics and representative tasks to Groq (`groq-sdk`, default `llama-3.3-70b-versatile`) with structured JSON prompt templates (`prompts/cluster-labeling.v1.*.txt`), Zod schema validation, one automatic correction retry, max-2 concurrency throttling, exponential backoff on `429`/`5xx`, and SHA-256 disk caching (`data/.llm-cache/`). If `GROQ_API_KEY` is unset, it falls back deterministically using keyword heuristics.
4. **Scoring & Ranking**: Computes observation weeks and ranks candidate clusters deterministically:
   $$\text{score} = \text{clamp}_{[0,1]}\!\left(\frac{\text{frequency\_per\_week}}{10}\right) \times \text{clamp}_{[0,1]}\!\left(\frac{\text{avg\_minutes}}{90}\right) \times w_{\text{ease}}$$
   Defaults use `ease_weights = [0.2, 0.4, 0.6, 0.8, 1.0]`, `efficiency = 0.8`, `$75/hr` labor rate, and `8` build hours. Re-running analysis preserves existing `automated` clusters while refreshing candidate opportunities.

---

## Using the MCP Server from Claude Desktop

`@autostep-mini/mcp` exposes 10 typed tools generated from one shared source of truth in `packages/tools` (`zod` schemas, tool descriptions, and executors). Nine tools enforce strict read-only `GET` access (`readOnlyHint: true`), and only one explicitly named write tool (`retriage_issue`) can mutate external state—and it requires `confirm: true`:

| Tool                         | Mode           | Parameters                                      | Purpose                                                                                                 |
| ---------------------------- | -------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `list_repo_issues`           | Read-only      | `repo`, `state?`, `label?`, `limit?`            | Live GitHub issue lookup (excluding PRs) via `GET /api/v1/connectors/github/issues`                     |
| `summarize_recent_activity`  | Read-only      | `repo`, `days`                                  | Live GitHub issues/PRs/commits summary, top contributors/labels, active mins & synced SQLite clusters   |
| `get_triage_runs`            | Read-only      | `limit?`                                        | Recent `github_issue_triage` runs with category/priority, applied labels, status, and minutes saved     |
| `find_automation_candidates` | Read-only      | `team?`, `limit?`                               | Ranked repetitive workflow candidates backed by analyzed SQLite clusters                                |
| `get_roi_report`             | Read-only      | `cluster_id?`                                   | Real measured ROI metrics (`runs_per_week`, `success_rate`, `confidence`, `data_sources`)               |
| `get_opportunity_details`    | Read-only      | `opportunity_id`                                | Cluster score breakdown, ease rationale, and sample activities                                          |
| `estimate_savings`           | Read-only      | `opportunity_id`, `hourly_rate?`, `efficiency?` | What-if weekly/annual savings calculator                                                                |
| `search_similar_tasks`       | Read-only      | `query`, `limit?`                               | Semantic cosine-similarity search across embedded activities                                            |
| `list_recent_webhook_events` | Read-only      | `limit?`                                        | Recent incoming webhook deliveries and verification/dispatch results                                    |
| `retriage_issue`             | Explicit write | `repo`, `issue_number`, `confirm: true`         | Re-run Groq triage, apply existing repo labels, post comment & Slack summary (requires `confirm: true`) |

| Tool                        | Mode          | Parameters                             | Purpose                                                                                             |
| --------------------------- | ------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `list_repo_issues`          | Read-only     | `repo`, `state?`, `label?`, `limit?`   | Live GitHub issue lookup (excluding PRs) via `GET /api/v1/connectors/github/issues`                 |
| `summarize_recent_activity` | Read-only     | `repo`, `days`                         | Live GitHub issues/PRs/commits summary, top contributors/labels, active mins & synced SQLite clusters |
| `get_triage_runs`           | Read-only     | `limit?`                               | Recent `github_issue_triage` runs with category/priority, applied labels, status, and minutes saved |
| `find_automation_candidates`| Read-only     | `team?`, `limit?`                      | Ranked repetitive workflow candidates backed by analyzed SQLite clusters                            |
| `get_roi_report`            | Read-only     | `cluster_id?`                          | Real measured ROI metrics (`runs_per_week`, `success_rate`, `confidence`, `data_sources`)           |
| `get_opportunity_details`   | Read-only     | `opportunity_id`                       | Cluster score breakdown, ease rationale, and sample activities                                      |
| `estimate_savings`          | Read-only     | `opportunity_id`, `hourly_rate?`, `efficiency?` | What-if weekly/annual savings calculator                                                     |
| `search_similar_tasks`      | Read-only     | `query`, `limit?`                      | Semantic cosine-similarity search across embedded activities                                        |
| `list_recent_webhook_events`| Read-only     | `limit?`                               | Recent incoming webhook deliveries and verification/dispatch results                                |
| `retriage_issue`            | Explicit write| `repo`, `issue_number`, `confirm: true`| Re-run Groq triage, apply existing repo labels, post comment & Slack summary (requires `confirm: true`) |

1. Build the workspace tools and MCP server (included in `pnpm run setup`), and ensure the API is running (`pnpm dev`):
   ```bash
   pnpm --filter @autostep-mini/tools build && pnpm --filter @autostep-mini/mcp build
   ```
2. Copy [apps/mcp/claude_desktop_config.example.json](apps/mcp/claude_desktop_config.example.json) into Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json` on Windows or `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS) and replace the path to `apps/mcp/dist/index.js`:
   ```json
   {
     "mcpServers": {
       "autostep-mini": {
         "command": "node",
         "args": ["/ABS/PATH/TO/autostep-mini/apps/mcp/dist/index.js"],
         "env": {
           "API_BASE_URL": "http://127.0.0.1:4000",
           "API_TIMEOUT_MS": "15000"
         }
       }
     }
   }
   ```
3. Inspect interactively (or run non-interactive CLI checks) with MCP Inspector:
   ```bash
   npx @modelcontextprotocol/inspector node apps/mcp/dist/index.js
   npx @modelcontextprotocol/inspector --cli node apps/mcp/dist/index.js --method tools/list
   ```

---

## GitHub Connector & Duration Estimation

Autostep Mini can ingest real engineering workflow logs directly from GitHub repositories into the `activities` table (`tool_source = "GitHub"`, `team = owner/repo`, `person = author`).

### Configuration & Endpoints

Set a fine-grained personal access token and comma-separated repository list in `.env`. Use the smallest scope that matches what you run:

- **Sync only** (read-only): `Metadata: Read`, `Contents: Read`, `Issues: Read`, `Pull requests: Read`.
- **GitHub issue auto-triage enabled**: the token also needs `Issues: Read and write` to add existing labels and post the summary comment. Prefer a separate, dedicated token for triage rather than widening the sync token.
- Token values are never returned by the API, logged, or included in error messages; status endpoints only report `token_configured`.

```dotenv
GITHUB_TOKEN=github_pat_...
GITHUB_REPOS=owner/repo-one,owner/repo-two
```

- `GET /api/v1/connectors/github/status` — Returns configuration presence (`token_configured` boolean without leaking `GITHUB_TOKEN`), configured `repos`, sync state (`idle | syncing | ok | error`), `last_synced_at`, `total_items_synced`, and latest GitHub rate-limit headers (`rate_limit_remaining`, `rate_limit_reset_at`).
- `POST /api/v1/connectors/github/sync` — Paginates issues (excluding PR items from `/issues`), pull requests, PR review comments, and commits via `@octokit/rest`. Supports incremental sync using persisted `last_synced_at` (or explicit `since`, `repos`, and `kinds` overrides), respects `x-ratelimit-remaining` / `x-ratelimit-reset` / `retry-after` headers with bounded backoff, and deduplicates rows cleanly across runs.
- `POST /api/v1/webhooks/github` — Verifies `X-Hub-Signature-256` (`GITHUB_WEBHOOK_SECRET`), deduplicates retries by `X-GitHub-Delivery`, returns `202`, and asynchronously ingests `ping`, `issues` (`opened`/`reopened`), and `pull_request` (`opened`/`ready_for_review`). Deploying an automation with `type: "github_issue_triage"` (`source: "github"`) enables live Groq-backed issue classification, safe existing-label application, summary commenting, Slack webhook notification (`SLACK_WEBHOOK_URL`), `DRY_RUN` support, and `automation_runs` logging (default `GITHUB_TRIAGE_MINUTES_SAVED=3`). See [docs/GITHUB_WEBHOOK.md](docs/GITHUB_WEBHOOK.md) for `cloudflared` / `ngrok` tunnel and GitHub repo webhook setup, and [docs/LIVE_DEMO.md](docs/LIVE_DEMO.md) for the end-to-end live demo runbook (`pnpm demo:check` plus recorded-mode fallback).
- `GET /api/v1/analysis/data-quality` — Summarizes observed dataset coverage (`total_activities`, `low_confidence` warning when `< 40` activities, `date_range`, `estimated_minutes` share, `clustering` item-count distribution, and `by_source` / `by_team` / `by_github_kind` breakdowns), filterable by `teams`, `sources`, and `github_kinds`.
- `POST /api/v1/analysis/run` — Accepts adjustable `distance_threshold`, `min_cluster_size` (auto-adapting down to `2..4` when `< 40` items and omitted), and scope filters (`teams`, `sources`, `github_kinds`) to combine multiple repositories and tool sources into a single run.

### Estimated Effort (`minutes_spent` & `minutes_estimated`)

GitHub issues and pull requests record wall-clock timestamps rather than active time worked. Every GitHub-ingested activity is flagged with `minutes_estimated = true` (shown as `(estimated)` in the opportunity detail drawer) and computed via logarithmic open-to-close compression capped to realistic active-work bounds:

- **Closed issues**: `clamp(round(10 + 12 * ln(1 + openHours)), 10, 120)` minutes (`15` min while open)
- **Closed / merged pull requests**: `clamp(round(15 + 18 * ln(1 + openHours)), 15, 180)` minutes (`25` min while open)
- **Review comments**: `clamp(round(5 + trimmedBodyLength / 80), 5, 20)` minutes
- **Commits**: `clamp(round(10 + min(20, nonEmptyMessageLines * 3)), 10, 30)` minutes

---

## Design Decisions & Trade-Offs

- **Why SQLite (`better-sqlite3` + Drizzle)?**
  Zero external database dependencies for a local-first prototype, single-file portability, synchronous WAL-mode reads for API + tests, and easy migration to Postgres later via Drizzle schema parity. Trade-off: single-writer lock and no horizontal read/write scaling.
- **Why in-process cosine similarity instead of a vector database?**
  Workforce task logs for a mid-size team run in the hundreds to tens of thousands of rows; keeping 384-dim `Float32Array` embeddings (1.5 KB/row) directly in SQLite `BLOB` columns and scanning dot products in Node (`apps/api/src/db/repositories/similarity.ts`) avoids running Qdrant/pgvector while staying sub-10ms up to ~50k rows.
- **Why multiplicative normalized scoring (`freq * duration * ease_weight`)?**
  Additive weights often promote frequent 2-minute micro-tasks or huge one-off quarterly projects. Multiplying clamped `[0, 1]` scales with explicit `ease_weight` ensures a candidate must score well across recurrence, time burden, _and_ technical feasibility to reach Rank #1.

---

## Known Prototype Limitations

- Single-node SQLite storage with in-memory agent session memory (cleared on API restart) and in-process background analysis runner (no durable Redis/BullMQ queue).
- Authentication & multi-tenancy are omitted; webhook endpoints authenticate with HMAC-SHA256 (`WEBHOOK_SECRET`), while dashboard routes assume a trusted local operator.
- Built-in live webhook automations currently include Lead-to-CRM (`lead_form_to_crm`) and GitHub Issue Auto-Triage (`github_issue_triage`); additional connector templates require registering handlers in `webhook-processor.ts`.
- ROI (`GET /api/v1/roi/summary`) computes exclusively from measured `automation_runs` and real before/after `activities` (labeling `"Not enough data yet"` when post-deployment manual data is absent and attaching `confidence` + `data_source: "measured" | "estimated"` on every number). `/api/v1/dev/simulate-after-data` is only registered in `NODE_ENV=development` and labeled illustrative.

---

## How I'd Adapt This to Autostep's Real Stack

1. **Multi-tenant Postgres + `pgvector`**: Replace SQLite + in-process cosine scan with tenant-scoped PostgreSQL tables, RLS policies, and `pgvector` HNSW indexes for semantic task search and incremental clustering.
2. **Event-driven ingestion & durable workers**: Replace synchronous/in-process `analysisRunner` and `setImmediate` webhook dispatch with Kafka/SQS queues and Temporal or BullMQ workers with dead-letter queues and per-connector rate limits.
3. **Real OAuth connector runtime**: Replace mock `leads` + single incoming Slack webhook with encrypted per-workspace OAuth token vaults (HubSpot, Salesforce, Jira, Slack, Google Workspace) and sandboxed step execution.
4. **Evaluation & observability**: Log cluster labeling accuracy, agent tool-call latency, and OpenTelemetry traces across Next.js -> Fastify -> Python ML, plus automated human-in-the-loop approval gates before activating write-capable automations.
