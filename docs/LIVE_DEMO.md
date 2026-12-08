# Live Demo Runbook

This walks through a real GitHub issue being triaged by Autostep: Groq classifies it, existing
repo labels are applied, a summary comment is posted, Slack is notified, and the run appears in
the Activity feed and the ROI page.

Recorded mode is the fallback: if GitHub or Groq is unreachable during the demo, cached responses
are replayed and the UI shows a **Recorded mode** banner. GitHub writes and Slack delivery are
paused in recorded mode so nothing misleading is written.

---

## 1. Prerequisites

- Node 20+, `pnpm install` completed.
- A GitHub repo you can open issues on, and a fine-grained token for it:
  - `Metadata: Read`, `Contents: Read`, `Pull requests: Read` for sync.
  - `Issues: Read and write` for triage (apply labels + post the summary comment).
- A Groq API key, a Slack incoming webhook URL for the demo channel, and Python 3.11 for the ML
  service.

Add these to the root `.env`:

```dotenv
GITHUB_TOKEN=github_pat_...
GITHUB_REPOS=your-org/your-repo
GITHUB_WEBHOOK_SECRET=<openssl rand -hex 32>
GROQ_API_KEY=gsk_...
GROQ_MODEL=openai/gpt-oss-120b
ML_SERVICE_URL=http://127.0.0.1:8000
SLACK_WEBHOOK_URL=https://hooks.slack.com/services/...
DRY_RUN=false
DEMO_RECORDED_FALLBACK=true
# Fill this after step 3 so demo:check can verify the public tunnel.
DEMO_TUNNEL_URL=
```

Use a dedicated repo for the demo. Triage only applies labels that already exist in that repo, so
create a few (for example `bug`, `feature`, `question`, `docs`, `priority: high`) before the demo.

---

## 2. Start the stack and run the pre-flight check

```bash
pnpm dev            # web :3000, api :4000, ml :8000
```

In a second terminal:

```bash
pnpm demo:check
```

Expected shape (the Slack line posts a real test message and the webhook line sends a signed ping):

```text
PASS  API                  http://127.0.0.1:4000 is responding
PASS  GitHub token         authenticated as your-login
PASS  Repo your-org/repo   reachable; token can apply triage labels/comments
PASS  Groq                 openai/gpt-oss-120b responded
PASS  Slack webhook        test message delivered
WARN  Webhook delivery     signed ping accepted locally; set DEMO_TUNNEL_URL ...
PASS  ML service           http://127.0.0.1:8000 is responding
PASS  Recorded cache       ...
Summary: 7 passed, 0 failed, 1 warnings
```

Fix every `FAIL` before continuing:

| Line            | Typical fix                                                     |
| --------------- | --------------------------------------------------------------- |
| GitHub token    | Token expired or missing `Issues` access; regenerate it.        |
| Repo            | Wrong `owner/repo`, or the token is not installed on that repo. |
| Groq            | Invalid `GROQ_API_KEY` or quota exhausted (429).                |
| Slack webhook   | The webhook was revoked; create a new one.                      |
| ML service      | `pnpm --filter @autostep-mini/ml dev` or check port 8000.       |
| Webhook delivery| `GITHUB_WEBHOOK_SECRET` missing, or the API is not running.     |

---

## 3. Open the tunnel

```bash
cloudflared tunnel --url http://127.0.0.1:4000
# or: ngrok http 4000
```

Copy the public HTTPS origin (for example `https://bright-otter.trycloudflare.com`) into `.env`:

```dotenv
DEMO_TUNNEL_URL=https://bright-otter.trycloudflare.com
```

Restart nothing; `demo:check` reads `.env` directly. Re-run `pnpm demo:check` and confirm the
webhook line says `PASS ... signed ping accepted through https://...` instead of the local warn.

---

## 4. Configure the GitHub webhook

In the demo repo: **Settings → Webhooks → Add webhook**

- **Payload URL:** `https://<your-tunnel>/api/v1/webhooks/github`
- **Content type:** `application/json`
- **Secret:** exactly the `GITHUB_WEBHOOK_SECRET` from `.env`
- **SSL verification:** enabled
- **Which events:** "Let me select individual events" → **Issues** (add **Pull requests** if you
  also want PR events), and keep **Pings** on for the initial delivery.
- **Active:** checked

After saving, open **Recent Deliveries**: the `ping` delivery should return `202`. If it returns
`401`, the secret does not match; if it returns `404`, the tunnel points at the wrong port.

---

## 5. Load data and deploy the triage automation

1. In the web UI, open **Activity → Sync GitHub** (or run the demo seed with `pnpm seed`).
2. Open **Overview → Run analysis** and wait for it to complete, so a cluster exists.
3. Deploy an automation of type `github_issue_triage` against that cluster:

```bash
# Pick a cluster id from the ranked candidates
CLUSTER_ID=$(curl -s http://127.0.0.1:4000/api/v1/opportunities \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).items[0].cluster_id))")

curl -s -X POST http://127.0.0.1:4000/api/v1/automations/deploy \
  -H 'content-type: application/json' \
  -d "{\"cluster_id\": ${CLUSTER_ID}, \"type\": \"github_issue_triage\", \"source\": \"github\", \"minutes_saved_per_run\": 3}"
```

This creates an enabled automation whose `config.source` is `github`. The webhook processor only
dispatches GitHub events to automations with that source, so do not change it to `generic`.

Check it is enabled:

```bash
curl -s "http://127.0.0.1:4000/api/v1/automations?enabled=true"
```

Keep `DRY_RUN=false` for the live demo. (`DRY_RUN=true` classifies and logs what it *would* do but
never touches GitHub or Slack.)

---

## 6. Run the demo

1. Open a new issue on the demo repo:

   ```text
   Title: Login page returns 500 after password reset

   Body: After resetting my password, the login form shows "Something went wrong".
   Steps: reset link → set password → sign in. Browser: Chrome 131.
   ```

2. Watch, in order:
   - **GitHub:** the issue receives existing repo labels and an `<!-- autostep-auto-triage -->`
     summary comment with category, priority, and applied labels.
   - **Slack:** the demo channel receives the triage summary.
   - **Activity → Webhook events:** a new `issues.opened` delivery with `Valid HMAC` and status
     `Handled` (expand it to see the dispatch result).
   - **Activity → Synced CRM leads and runs:** a new automation run with `minutes saved`.
   - **ROI:** the deployed workflow gains an executed run; `Tasks automated`, `Hours saved / week`,
     and the run count update after the page's next refetch (reload if needed).

3. Confirm from the API:

```bash
curl -s "http://127.0.0.1:4000/api/v1/automations/triage-runs?limit=5"
```

A healthy run has `status: "executed"`, `comment_posted: true`, `applied_labels: [...]`, and
`recorded: false`.

---

## 7. Recorded mode (offline fallback)

`DEMO_RECORDED_FALLBACK=true` (default) enables a safety net for the live demo:

- Successful GitHub issue/label/comment reads and GitHub live lookups are cached under
  `data/demo-cache/`; successful triage classifications are cached as a reusable fixture.
- If GitHub or Groq fails mid-demo:
  - cached GitHub reads are replayed,
  - if Groq fails, the last successful triage classification is replayed,
  - GitHub label/comment writes and Slack delivery are **skipped** (no misleading external
    state), and the run is stored with `recorded: true` and `minutes_saved: 0`.
- The web UI shows a **Recorded mode** banner on every page explaining what happened, and
  Settings → status includes `demo.recorded_mode` with the reasons.

Warm the cache before a demo by running one real issue through the flow while everything is
online. `pnpm demo:check` warns when no triage fixture exists yet. Restarting the API clears the
"recorded mode" banner; the cached files remain.

To disable the fallback entirely, set `DEMO_RECORDED_FALLBACK=false`.

---

## 8. Troubleshooting

| Symptom                                    | Cause / fix                                                                 |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| Webhook delivery `401`                     | Secret on GitHub does not match `GITHUB_WEBHOOK_SECRET`.                    |
| Webhook delivery `404`                     | Tunnel points at the web UI or wrong port; target `:4000`.                  |
| Event stored but nothing happens           | No enabled `github_issue_triage` automation with `config.source = "github"`. |
| "Failed fetching GitHub labels/comments"   | Token lacks `Issues` read access, or the repo name is wrong.                |
| Labels not applied                         | The suggested labels do not exist in the repo; triage only applies existing labels. |
| Comment posted but Slack silent            | `SLACK_WEBHOOK_URL` unset or the webhook was revoked.                       |
| `Groq triage classification failed`        | Bad key, quota, or an API outage; recorded mode replays the last fixture if enabled. |
| Analysis/embeddings fail                   | ML service down; check `pnpm demo:check` and `http://127.0.0.1:8000/health`. |
| ROI numbers do not move                    | The run must finish first; reload ROI. Recorded-mode runs save 0 minutes.   |

## 9. After the demo

- Disable or delete the GitHub webhook on the demo repo.
- Stop the tunnel process.
- Delete or disable the `github_issue_triage` automation if the repo should not be auto-triaged.
- Keep `DEMO_RECORDED_FALLBACK=true` for future rehearsals; cached files stay in the ignored
  `data/demo-cache/` directory.
