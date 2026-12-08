# Autostep Mini — Architecture & Coding Conventions

## Monorepo Overview

`autostep-mini` is a pnpm workspace monorepo combining TypeScript applications with a Python ML microservice and local SQLite storage.

### Workspace Layout

- `/apps/web` (`@autostep-mini/web`) — Next.js 14 frontend (App Router, TypeScript, Tailwind CSS) running on port `3000`.
- `/apps/api` (`@autostep-mini/api`) — Fastify HTTP API in TypeScript (`tsx` for dev, `zod` for boundary validation, `pino` request-id logging, plugin routes under `/api/v1`, OpenAPI docs at `/docs`, global `{ error: { code, message } }` error envelope) running on `API_PORT` (default `4000`).
- `/apps/mcp` (`@autostep-mini/mcp`) — Model Context Protocol (MCP) server in TypeScript built on `@modelcontextprotocol/sdk` over stdio.
- `/services/ml` (`@autostep-mini/ml`) — Python 3.11 FastAPI microservice (`requirements.txt`) running on port `8000` (`ML_SERVICE_URL`).
- `/prompts` — Versioned LLM prompt templates loaded by `apps/api/src/services/prompt-loader.ts`.
- `/data` — Sample seed data (committed) and local SQLite database files (`*.db`, `*.sqlite`, `*.sqlite3`, gitignored).

### Service Boundaries & Data Flow

1. `apps/web` communicates exclusively with `apps/api` over HTTP JSON.
2. `apps/api` owns persistence (`/data` SQLite), webhook verification (`WEBHOOK_SECRET`), LLM calls (`GROQ_API_KEY`, `GROQ_MODEL`), and calls `services/ml` via `ML_SERVICE_URL`.
3. `apps/mcp` exposes typed MCP tools/resources to AI clients and delegates domain/API calls through validated schemas.
4. `services/ml` is a stateless Python FastAPI service exposing typed Pydantic v2 request/response contracts.

---

## Environment Variables

Defined in root `.env.example` (copy to `.env` locally; never commit `.env`):

- `GROQ_API_KEY` — API key for Groq chat and JSON calls.
- `GROQ_MODEL` — Model identifier (e.g., `llama-3.3-70b-versatile`).
- `ML_SERVICE_URL` — Base URL for the FastAPI ML service (default `http://127.0.0.1:8000`).
- `API_PORT` — Port for the Fastify API server (default `4000`).
- `DATABASE_PATH` — Path to the SQLite database file (default `data/autostep.db`, resolved relative to repo root).
- `WEBHOOK_SECRET` — Shared HMAC secret used to verify incoming webhooks.
- `GITHUB_TOKEN` — Fine-grained read-only GitHub personal access token for the GitHub connector.
- `GITHUB_REPOS` — Comma-separated `owner/repo` repositories to ingest (e.g., `acme/ops-automation,acme/billing-sync`).
- `GITHUB_WEBHOOK_SECRET` — Shared HMAC-SHA256 secret used to verify `X-Hub-Signature-256` on `POST /api/v1/webhooks/github`.
- `GITHUB_TRIAGE_MINUTES_SAVED` — Configurable baseline minutes saved per manually triaged GitHub issue (default `3`).
- `DRY_RUN` — When `true`, GitHub auto-triage logs intended label, comment, and Slack writes without mutating GitHub or posting to Slack.

---

## Coding Conventions (Non-Negotiable)

### 1. Strict TypeScript Everywhere

- Extend root `tsconfig.base.json` (`strict: true`, `noImplicitAny: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`).
- Use explicit return types on exported functions and boundary handlers.
- Prefer `import type` for type-only imports (`@typescript-eslint/consistent-type-imports`).

### 2. Zero `any`

- `any` is forbidden across the entire repository (`@typescript-eslint/no-explicit-any: "error"`).
- When receiving untrusted data, type it as `unknown` and parse it immediately with a `zod` schema.

### 3. Zod Validation at Every Boundary

- Parse and validate **all** external inputs at system boundaries using `zod` (`safeParse`):
  - Process environment variables (`process.env`)
  - HTTP request bodies, query strings, route params, and webhook headers
  - Responses from external APIs (`services/ml`, Anthropic, third-party webhooks)
  - MCP tool arguments in `apps/mcp`
- Derive TypeScript types from schemas via `z.infer<typeof Schema>` to avoid drift.

### 4. Small, Focused Functions

- Keep functions small (aim for under 30 lines) with a single clear responsibility.
- Prefer early returns (guard clauses) over nested `if/else` blocks.
- Separate pure domain transformations from side-effecting I/O (HTTP, filesystem, SQLite, logging).

### 5. Errors Returned as Typed Results (No Control-Flow Exceptions)

- Do **not** throw exceptions for expected domain, validation, or I/O failures.
- Return an explicit discriminated union `Result<T, E>`:

```ts
export type Result<T, E = Error> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });
```

- Use `zod`'s `.safeParse()` (never `.parse()`) and convert failures into `err(...)`.
- Reserve `try/catch` strictly for wrapping third-party libraries that throw, immediately converting caught values into a typed `Result`.

### 6. Structured Logging (`pino`)

- Never use `console.log` in `apps/api` or `apps/mcp` (Note: `apps/mcp` uses stdio for JSON-RPC, so any diagnostic logs in `apps/mcp` must go to `stderr` only).
- Log structured context objects (`request.log.info({ ... }, "message")`) via Fastify's Pino logger.

### 7. Python Conventions (`services/ml`)

- Target Python 3.11+ with full type hints on all function signatures.
- Validate all FastAPI inputs and outputs with `pydantic` v2 `BaseModel` schemas.
- Keep route handlers thin and helper functions small and pure.

---

## Database (`apps/api` SQLite + Drizzle)

- Schema lives in `apps/api/src/db/schema.ts` and exported typed models in `apps/api/src/db/models.ts`.
- After editing the schema, generate a new migration with `pnpm db:generate` and commit the resulting SQL + `meta/` files under `apps/api/drizzle/`.
- `openDatabase()` (`apps/api/src/db/client.ts`) enables `PRAGMA journal_mode = WAL` and `PRAGMA foreign_keys = ON` on every connection and returns a typed `Result`.
- Run `pnpm db:migrate` to apply pending migrations or `pnpm db:reset` to recreate and migrate the local database from scratch.

### Repositories (`apps/api/src/db/repositories`)

- All DB access goes through `apps/api/src/db/repositories`; route handlers never build queries directly.
- Every repository function returns `Result<T, RepoError>` (no thrown exceptions for expected DB/validation errors).
- `better-sqlite3` transactions are synchronous (`db.transaction((tx) => { ... })`); never pass an `async` callback.
- Activity embeddings are stored as raw native-endian `Float32Array` BLOBs and queried via in-process cosine similarity.

---

## Common Commands

- `pnpm dev` — Starts `web` (`:3000`), `api` (`:4000`), and `ml` (`:8000`) concurrently.
- `pnpm dev:mcp` — Starts the MCP stdio server in watch mode.
- `pnpm test` — Runs workspace test suites (Vitest in `apps/api`).
- `pnpm db:migrate` — Applies SQLite Drizzle migrations to `DATABASE_PATH`.
- `pnpm db:reset` — Deletes the local SQLite database files and re-applies migrations.
- `pnpm data:generate` — Generates deterministic synthetic activity data in `/data`.
- `pnpm build` — Builds all TypeScript workspace packages.
- `pnpm typecheck` — Runs `tsc --noEmit` across all TypeScript packages.
- `pnpm lint` — Runs ESLint across the monorepo.
- `pnpm format` — Formats files with Prettier.
