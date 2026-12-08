#!/usr/bin/env bash
# Trigger the "lead_form_to_crm" automation via POST /api/v1/webhooks/generic
#
# Prerequisites:
#   1. Start the API server (`pnpm --filter @autostep-mini/api dev`)
#   2. Deploy the top cluster automation first (sets deployed_at + enables lead_form_to_crm):
#        curl -sS -X POST "http://127.0.0.1:4000/api/v1/automations/deploy" \
#          -H "Content-Type: application/json" -d '{}' | jq .
#
# Usage:
#   WEBHOOK_SECRET="replace-with-strong-webhook-secret" ./scripts/trigger-lead-webhook.sh
#   API_BASE_URL="http://127.0.0.1:4000" LEAD_EMAIL="alex@acme.io" ./scripts/trigger-lead-webhook.sh

set -euo pipefail

API_BASE_URL="${API_BASE_URL:-http://127.0.0.1:4000}"
WEBHOOK_SECRET="${WEBHOOK_SECRET:-replace-with-strong-webhook-secret}"
LEAD_EMAIL="${LEAD_EMAIL:-alex.rivera@acmecorp.com}"
LEAD_NAME="${LEAD_NAME:-Alex Rivera}"
LEAD_COMPANY="${LEAD_COMPANY:-Acme Corp}"
LEAD_PHONE="${LEAD_PHONE:-+1-415-555-0192}"
TIMESTAMP="$(date +%s)"

PAYLOAD="$(cat <<JSON
{"name":"${LEAD_NAME}","email":"${LEAD_EMAIL}","company":"${LEAD_COMPANY}","phone":"${LEAD_PHONE}","source":"webform_pricing_page","notes":"Requested enterprise demo"}
JSON
)"

if command -v openssl >/dev/null 2>&1; then
  SIGNATURE="$(printf '%s.%s' "${TIMESTAMP}" "${PAYLOAD}" | openssl dgst -sha256 -hmac "${WEBHOOK_SECRET}" -hex | sed 's/^.* //')"
elif command -v node >/dev/null 2>&1; then
  SIGNATURE="$(node -e '
    const crypto = require("node:crypto");
    const [secret, ts, body] = process.argv.slice(1);
    process.stdout.write(crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex"));
  ' "${WEBHOOK_SECRET}" "${TIMESTAMP}" "${PAYLOAD}")"
else
  echo "Error: requires openssl or node to compute HMAC-SHA256 signature" >&2
  exit 1
fi

echo "Sending signed generic lead webhook to ${API_BASE_URL}/api/v1/webhooks/generic ..."
curl -sS -i -X POST "${API_BASE_URL}/api/v1/webhooks/generic" \
  -H "Content-Type: application/json" \
  -H "X-Timestamp: ${TIMESTAMP}" \
  -H "X-Signature: sha256=${SIGNATURE}" \
  -d "${PAYLOAD}"

echo ""
echo "Check CRM leads and automation run logs:"
echo "  curl -sS ${API_BASE_URL}/api/v1/automations/leads"
echo "  curl -sS ${API_BASE_URL}/api/v1/automations/runs"
