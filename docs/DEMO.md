# Autostep Mini — 90-Second Live Demo

**What this is.** A working prototype, not a copy of Autostep. It shows MCP tools, a Groq agent, signed
GitHub webhooks, embeddings + clustering, and dashboards — all running on a real repo and real data.

**Fixed facts for this demo (say these, don't improvise):**

- Repo: `AbhinavKatare/Chatbolt`
- Dataset: **28 items** — 26 commits, 1 issue, 1 PR, 0 review comments
- Model: `openai/gpt-oss-120b` via Groq
- Automation: `github_issue_triage`, applied to new `issues.opened` events only
- 28 items is under the 40-item threshold, so the app itself flags results as low confidence. Say it
  before anyone asks.

---

## Before you record

Run these in order. It takes about five minutes.

1. **Start the stack.** Keep this terminal open.
   ```bash
   pnpm dev
   ```
   Expect web `:3000`, api `:4000`, ml `:8000`. If the ML service is not up, analysis fails and the
   demo has no clusters.

2. **Start the tunnel.**
   ```bash
   pnpm tunnel
   ```
   Copy the **Payload URL** it prints (`https://<random>.trycloudflare.com/api/v1/webhooks/github`).
   This URL **changes on every restart** — never reuse yesterday's.

3. **Point the GitHub webhook at the new URL.** Repo → Settings → Webhooks → your webhook → Edit →
   paste the new Payload URL → Update webhook. Open **Recent Deliveries** and confirm the `ping` row
   is green / `202`. A `401` means the secret does not match; a `404` means the tunnel points at the
   wrong port (it must be `:4000`).

4. **Go live.** In `.env` set:
   ```dotenv
   DRY_RUN=false
   DEMO_TUNNEL_URL=https://<your-tunnel>
   ```
   Restart the API so the new `DRY_RUN` is read (`Ctrl+C` and `pnpm dev`, or touch any file under
   `apps/api/src`).

5. **Run the pre-flight check.**
   ```bash
   pnpm demo:check
   ```
   Every line must say `PASS` except at most one `WARN` about notifications being log-only. Fix
   anything that says `FAIL` before recording. The webhook line must say *“signed ping accepted
   through https://…”* — if it says “accepted locally”, step 4 did not take effect.

6. **Sanity-check the Settings page.** GitHub `Configured`, Webhook health `Signature valid`, LLM
   last call `Succeeded`, DRY_RUN `Disabled`.

7. **Warm it up.** Run one analysis so clustering is not cold, and open one throwaway issue titled
   `warmup ignore` and let it triage. It proves the path end to end and gives the Activity feed a
   recent row.

8. **Have the test issue ready to paste** (title and body in your clipboard):

   ```text
   Title: Login button not working on mobile

   Body: On iPhone Safari the login button does nothing when tapped.
   Steps: open site -> tap Log in -> enter email and password -> tap Log in.
   Nothing happens. Chrome on desktop works.
   ```

9. **Window layout.** One window: GitHub repo open on the Issues tab. Second window: `localhost:3000`
   at 100% zoom. Close unrelated tabs.

---

## The script (~185 spoken words)

### 0:00–0:08 — Overview (`/`)

- **Click:** Open `http://localhost:3000`. Leave it on **Overview**.
- **Say:** “This is a prototype I built, not a copy of Autostep. It shows MCP, an agent, webhooks,
  embeddings, and dashboards, running on my real GitHub repo.”

### 0:08–0:20 — Settings

- **Click:** Sidebar → **Settings**. Point at three cards only: **GitHub**, **Webhook health**,
  **LLM**.
- **Say:** “First, the Settings page. GitHub is connected. Groq is answering. The webhook is healthy,
  and the last delivery had a valid signature. Nothing here is mocked.”
- **Look for:** GitHub badge `Configured` and “28 GitHub items stored locally”; Webhook health badge
  `Signature valid`; LLM model `openai/gpt-oss-120b` and Last call `Succeeded`.

### 0:20–0:38 — Run analysis on the real repo

- **Click:** **Run analysis** in the top-right of the header. Let the badge step through Embedding →
  Clustering → Labeling → Ranking until **Run #N ready**. Then click **Overview**.
- **Say:** “Now I run analysis on my real repo. It embeds every item, groups similar work, and Groq
  names each group. One honest caveat: only twenty-eight items, so the app flags this as low
  confidence.”
- **Look for:** the amber banner *“Low-confidence results: 28 activities in scope (under 40)”*, and
  the data-source line “26 measured, 2 estimated (GitHub durations are derived from open-to-close
  time)”.

### 0:38–0:58 — Open a new issue, live

- **Click:** Go to GitHub → **Issues → New issue**. Paste the title and body from the checklist.
  Click **Submit new issue**. Count “one, two…” out loud.
- **Click:** Switch to `localhost:3000` → **Activity**. The feed polls every 3 seconds.
- **Click:** When the new row appears (`#<id> github` · `Valid HMAC` · `Handled`), click it once to
  expand **Payload** and **Dispatch result**.
- **Click:** Switch back to GitHub and reload the issue.
- **Say:** “Next, I open a new issue on GitHub, live. Watch the Activity page. The delivery arrives,
  signature valid. A few seconds later, the issue already has a label and a written summary from
  Groq. I never touched it.”
- **Look for:** a `bug` (or `enhancement`/`question`) label and one comment starting with
  **Summary:**, then Category, Priority, and the labels added.

### 0:58–1:10 — Ask the agent

- **Click:** Sidebar → **Agent**. Type **“What did the automation do today?”** and press Enter. Click
  one tool card open to show its arguments and JSON summary.
- **Say:** “Let's ask the agent what it did today. You can see each tool call and its arguments. The
  answer is built from the database.”
- **Look for:** tool cards named `get_triage_runs` and/or `list_recent_webhook_events`, then an answer
  quoting this issue's number and label.

### 1:10–1:22 — ROI

- **Click:** Sidebar → **ROI**. Point at the confidence strip, then the four KPI cards, then the
  **Deployed workflows** table.
- **Say:** “On ROI, every number is labelled. This one is measured from real runs. This one is
  estimated, and it says so. No simulated data.”
- **Look for:** `Measured` tags on runs/week and success rate; `Estimated` tags where a number is
  projected; the table's **Runs** column showing your live run.

### 1:22–1:30 — Close

- **Click:** Nothing. Stay on ROI.
- **Say:** “The code is on GitHub. I can adapt it to your stack in week one.”

---

## If the webhook fails mid-recording

Stay calm and narrate what you are doing. In order:

1. **Check the badge.** `Invalid HMAC` or a `401` in GitHub Recent Deliveries → the secret in GitHub
   does not match `GITHUB_WEBHOOK_SECRET`. Don't edit secrets on camera; say “the secret drifted,
   I'll re-sync it after this” and move on.
2. **`404` or nothing arrives at all** → the tunnel died or points at the wrong port. In a second
   terminal run `pnpm tunnel`, take the new URL, update the webhook Payload URL on GitHub, then use
   **Recent Deliveries → Redeliver** on the real delivery. Redeliver reuses the same delivery id, so
   it is processed exactly once.
3. **Delivery arrives but the issue stays bare** → open the expanded **Dispatch result**. If it says
   no matching automation, the `github_issue_triage` automation is disabled or its config source is
   not `github`. Re-enable it after the recording; do not redeploy live.
4. **The amber “Recorded mode” banner appears** → GitHub or Groq failed and cached responses are being
   replayed. GitHub writes were skipped, so no label will appear. Say it plainly: “the live call
   dropped, so this is the recorded fallback — writes are paused by design.” Then continue to the
   agent and ROI beats; they still work.
5. **Groq is rate-limited** → the triage run is marked failed and the issue gets nothing. Skip the
   GitHub reveal, show the Activity feed's `Handled` delivery with the error in **Dispatch result**,
   and keep going.

Never fake a label, and never claim a run happened that the ROI page does not show.

---

## Reset for retakes

**Fast retake (recommended).** Do nothing destructive. Open a *new* issue with the same title plus a
suffix, e.g. `Login button not working on mobile (take 2)`. Triage only reacts to `issues.opened`, old
runs stay in the history, and ROI numbers stay measured.

**Clean retake.** Wipes activities, clusters, webhook events, automations, and runs — then re-import:

```bash
pnpm demo:reset -- --empty
```

Then: **Activity → Sync GitHub** (28 items return) → **Run analysis** → deploy the triage automation
again. Close the previous test issue on GitHub so it is not mistaken for a new one.

> Do **not** run plain `pnpm demo:reset`. It re-seeds 600 synthetic sample activities, and this demo
> promises no simulated data.

---

## Do not click these while recording

- **“Simulate illustrative after-data (dev)”** on Overview or ROI — it injects fake post-deployment
  data and lights up a `Sample data` tag.
- **“Load sample data”** or **“Import CSV or JSON”** — same problem.
- The **Slack** card on Settings — it is unrelated to this demo and reads `Not configured`.
