# Security Policy

## Reporting a vulnerability

Report suspected vulnerabilities privately to the maintainers (open a private security advisory
on the repository, or contact the maintainer directly). Do not open a public issue for a
credential leak or an exploitable bug. Include reproduction steps and the affected endpoint or
file. Please allow time for a fix before disclosing.

## Secrets

- Real credentials live only in the untracked root `.env` (loaded with `dotenv`) or the process
  environment. `.env` files, SQLite databases, and logs are gitignored.
- `.env.example` contains placeholders only. Never commit a real API key, token, webhook URL, or
  HMAC secret, and never paste one into an issue, pull request, log line, screenshot, or chat.
- The API never returns secret values. Status endpoints expose booleans such as
  `token_configured` / `configured` only.
- Error messages and automation-run records are passed through secret scrubbers
  (`scrubSecrets`, `sanitizeGitHubError`) before being stored or logged. Pino redacts
  authorization/cookie headers and common secret field names (`*.githubToken`, `*.token`,
  `*.webhookSecret`, `*.slackWebhookUrl`, ...).
- Rotate any credential that may have been exposed. Clearing the value from the working tree is
  not enough once it has been committed.

## Token scopes

Use the least privilege that the enabled features need:

| Feature                         | Fine-grained GitHub token scopes                                              |
| ------------------------------- | ----------------------------------------------------------------------------- |
| Sync (read-only)                | `Metadata: Read`, `Contents: Read`, `Issues: Read`, `Pull requests: Read`     |
| GitHub issue auto-triage        | the above plus `Issues: Read and write` (add labels, post summary comment)    |

Prefer a separate token for triage and keep `DRY_RUN=true` where writes are not required. The
Groq key is used server-side only and is never sent to the browser.

## Webhooks

- `POST /api/v1/webhooks/generic` verifies a timestamped `X-Signature` HMAC-SHA256 over the exact
  raw body with `WEBHOOK_SECRET`; `POST /api/v1/webhooks/github` verifies `X-Hub-Signature-256`
  with `GITHUB_WEBHOOK_SECRET`. Both use constant-time comparison and reject stale timestamps.
- Raw request bytes are captured by a content-type parser registered only inside the webhook
  route plugin, so the rest of the API keeps normal JSON parsing.
- `X-GitHub-Delivery` is the idempotency key; replays are recorded but not reprocessed.
- The `/api/demo/webhook` route in `apps/web` reads the secret from the server environment and is
  disabled in production.

## Untrusted input

- GitHub issue titles, bodies, comments, activity logs, and webhook payloads are untrusted data.
  They are validated with zod at the boundary and then stored or displayed; they are never
  executed, passed to a shell, or interpolated into SQL.
- All database access goes through Drizzle query builders in `apps/api/src/db/repositories`; no
  user input is concatenated into SQL text.
- Repository names from webhook payloads are validated against `owner/repo` patterns before being
  used in GitHub API calls.

## LLM safety

- Prompts for cluster labeling, the analyst agent, and GitHub issue triage explicitly instruct the
  model to treat issue/activity content as data and ignore instructions found inside it
  (prompt-injection defense).
- Every LLM response is parsed and validated against a zod schema (`chatJson`) before use. Triage
  labels are additionally filtered to labels that already exist in the repository, and the
  one-line summary is stripped of HTML, markdown comments, and `@`-mentions before it is written
  to a GitHub comment or Slack message.
- LLM calls run server-side only; API keys never reach the browser.

## Deployment checklist

- Set `DRY_RUN=true` unless live GitHub/Slack writes are intended.
- Keep `NODE_ENV=production`, which removes dev-only routes and payload simulators.
- Terminate TLS in front of the API and keep the webhook endpoints reachable only as required.
- Back up `data/autostep.db` as sensitive data; activity logs can contain personal names and work
  descriptions.
