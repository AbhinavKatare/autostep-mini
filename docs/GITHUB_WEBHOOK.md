# Live GitHub Webhooks Setup (Localhost Tunnel)

Autostep Mini exposes `POST /api/v1/webhooks/github` to ingest GitHub webhook deliveries in real time:

- Verifies `X-Hub-Signature-256` (`sha256=<hex>` HMAC-SHA256 of the raw request body using `GITHUB_WEBHOOK_SECRET`, constant-time compared).
- Uses `X-GitHub-Delivery` as an idempotency key so retries are logged in `webhook_events` without duplicate processing.
- Responds `202 Accepted` immediately and processes `ping`, `issues` (`opened`, `reopened`), and `pull_request` (`opened`, `ready_for_review`) asynchronously while safely logging and ignoring other events.

---

## 1. Set `GITHUB_WEBHOOK_SECRET` and Start the Stack

Generate a 32-byte random secret:

```bash
openssl rand -hex 32
```

Add it to your root `.env`:

```dotenv
GITHUB_WEBHOOK_SECRET=<paste-generated-hex-secret>
```

Start the API (`http://localhost:4000`), ML service, and web UI (`http://localhost:3000`):

```bash
pnpm dev
```

---

## 2. Expose Localhost with a Tunnel

GitHub requires a publicly reachable HTTPS endpoint. Pick either **Cloudflare Tunnel (`cloudflared`)** or **ngrok**.

### Option A: `cloudflared` (recommended, no account needed for Quick Tunnels)

```bash
cloudflared tunnel --url http://localhost:4000
```

Look for the printed URL such as:

```text
https://random-words-example.trycloudflare.com
```

### Option B: `ngrok`

```bash
ngrok http 4000
```

Copy the HTTPS forwarding URL such as:

```text
https://abcd-123-45-67-89.ngrok-free.app
```

---

## 3. Configure the Webhook in GitHub Repo Settings

1. Open your repository on GitHub and go to **Settings -> Webhooks -> Add webhook**.
2. Fill in the fields:
   - **Payload URL**: `https://<your-tunnel-host>/api/v1/webhooks/github`
   - **Content type**: `application/json`
   - **Secret**: `<the exact GITHUB_WEBHOOK_SECRET from .env>`
   - **SSL verification**: **Enable SSL verification**
3. Under **Which events would you like to trigger this webhook?**, choose **Let me select individual events** and check:
   - **Issues** (`opened`, `reopened` are ingested; other actions are ignored cleanly)
   - **Pull requests** (`opened`, `ready_for_review` are ingested; other actions are ignored cleanly)
4. Keep **Active** checked and click **Add webhook**.

---

## 4. Verify Deliveries

- GitHub immediately sends a `ping` event. Under **Recent Deliveries**, confirm a green `202` response containing `"accepted": true, "event": "ping"`.
- Open or reopen an Issue or Pull Request in the repo, or click **Redeliver** on an existing delivery in GitHub's UI to verify `X-GitHub-Delivery` idempotency (`"duplicate": true` on retry).
- View every verified, rejected, ignored, and duplicate delivery in the live feed at `http://localhost:3000/activity` or query `GET http://localhost:4000/api/v1/webhooks/events?source=github`.
