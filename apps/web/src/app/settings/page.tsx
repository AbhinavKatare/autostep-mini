"use client";

import {
  Bot,
  Check,
  Copy,
  FlaskConical,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  Webhook
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { PanelListSkeleton } from "@/components/loading-skeletons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AutostepApiError } from "@/lib/api/client";
import {
  useSendSlackTestMutation,
  useSettingsStatusQuery,
  useSyncGitHubMutation
} from "@/lib/query/hooks";
import { cn, formatRelativeTime } from "@/lib/utils";

function DetailRow({ label, children }: { label: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-border py-2 first:border-t-0 first:pt-0">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right font-medium text-foreground">{children}</dd>
    </div>
  );
}

function describeGitHubError(error: unknown): string {
  if (error instanceof AutostepApiError) {
    switch (error.code) {
      case "CONNECTOR_NOT_CONFIGURED":
        return "GitHub is not fully configured. Set GITHUB_TOKEN and GITHUB_REPOS in .env, then restart the API.";
      case "GITHUB_AUTH_ERROR":
        return "GitHub rejected the token. Check that GITHUB_TOKEN is valid, read-only, and can access every listed repository.";
      case "GITHUB_RATE_LIMITED":
        return "GitHub's API rate limit was reached. Wait for the reset time shown above, then sync again.";
      case "SYNC_IN_PROGRESS":
        return "A sync is already running. Wait for it to finish, then refresh this page.";
      case "GITHUB_UPSTREAM_ERROR":
        return "GitHub returned an error. Try again shortly; if it persists, verify the repository names and token permissions.";
      case "NETWORK_ERROR":
        return "Cannot reach the Autostep API. Confirm the backend is running on port 4000.";
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : "GitHub sync failed. Please try again.";
}

function describeSlackError(error: unknown): string {
  if (error instanceof AutostepApiError) {
    if (error.code === "SLACK_NOT_CONFIGURED") {
      return "SLACK_WEBHOOK_URL is not configured. Add a Slack incoming webhook URL to .env and restart the API.";
    }
    if (error.code === "SLACK_TEST_FAILED") {
      return error.message;
    }
    if (error.code === "NETWORK_ERROR") {
      return "Cannot reach the Autostep API. Confirm the backend is running on port 4000.";
    }
    return error.message;
  }
  return error instanceof Error ? error.message : "Could not send the Slack test message.";
}

export default function SettingsPage(): JSX.Element {
  const settingsQuery = useSettingsStatusQuery();
  const syncGitHub = useSyncGitHubMutation();
  const slackTest = useSendSlackTestMutation();

  const [syncError, setSyncError] = useState<string | null>(null);
  const [slackError, setSlackError] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    setWebhookUrl(`${window.location.origin}/api/v1/webhooks/github`);
  }, []);

  if (settingsQuery.isLoading) {
    return <PanelListSkeleton rows={6} />;
  }

  if (settingsQuery.isError || settingsQuery.data === undefined) {
    const message =
      settingsQuery.error instanceof AutostepApiError
        ? settingsQuery.error.isNetworkError
          ? "Cannot reach the Autostep API. Confirm the backend is running on port 4000 and reload this page."
          : settingsQuery.error.message
        : "Failed to load settings. Confirm the API server is running and reload this page.";

    return (
      <div className="border-y border-destructive/40 py-8">
        <h2 className="text-base font-semibold text-destructive">Failed to load settings</h2>
        <p className="mt-1 text-sm text-muted-foreground">{message}</p>
      </div>
    );
  }

  const data = settingsQuery.data;
  const github = data.github;
  const lastDelivery = data.webhook.last_delivery;
  const lastCall = data.llm.last_call;

  const itemCounts = [
    { label: "Issues", value: github.item_counts.issue },
    { label: "Pull requests", value: github.item_counts.pr },
    { label: "Review comments", value: github.item_counts.review_comment },
    { label: "Commits", value: github.item_counts.commit }
  ];

  const handleSync = (): void => {
    setSyncError(null);
    syncGitHub.mutate(undefined, {
      onError(error) {
        setSyncError(describeGitHubError(error));
      }
    });
  };

  const handleSlackTest = (): void => {
    setSlackError(null);
    slackTest.mutate(undefined, {
      onError(error) {
        setSlackError(describeSlackError(error));
      }
    });
  };

  const handleCopy = async (): Promise<void> => {
    if (webhookUrl.length === 0) {
      return;
    }
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      setCopyError(null);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError("Could not copy automatically. Select the URL and copy it manually.");
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-border pb-4">
        <h2 className="text-base font-semibold text-foreground">Workspace connections</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Configuration and health only. Secret values are never displayed; this page reports
          whether each integration is configured.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* GitHub */}
        <section className="rounded-lg border border-border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-foreground">GitHub</h2>
            </div>
            <Badge variant={github.configured ? "success" : "warning"}>
              {github.configured ? "Configured" : "Not configured"}
            </Badge>
          </div>

          <dl className="mt-4 text-xs">
            <DetailRow label="Repositories syncing">
              {github.repos.length > 0 ? github.repos.join(", ") : "None configured"}
            </DetailRow>
            <DetailRow label="Last sync">
              {github.last_synced_at !== null ? (
                <span className="tabular-nums">
                  {formatRelativeTime(github.last_synced_at)}
                </span>
              ) : (
                "Never synced"
              )}
            </DetailRow>
            <DetailRow label="Connector status">
              <Badge
                variant={
                  github.status === "error"
                    ? "destructive"
                    : github.status === "syncing"
                      ? "warning"
                      : "secondary"
                }
              >
                {github.status}
              </Badge>
            </DetailRow>
            <DetailRow label="GITHUB_TOKEN">
              <Badge variant={github.token_configured ? "secondary" : "warning"}>
                {github.token_configured ? "Configured" : "Not configured"}
              </Badge>
            </DetailRow>
          </dl>

          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {itemCounts.map((item) => (
              <div key={item.label} className="rounded border border-border bg-background px-2.5 py-2">
                <p className="text-[11px] text-muted-foreground">{item.label}</p>
                <p className="text-sm font-semibold tabular-nums text-foreground">{item.value}</p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            {github.item_counts.total} GitHub items stored locally
            {github.total_items_synced > 0
              ? ` · ${github.total_items_synced} inserted by previous syncs`
              : ""}
          </p>

          <div className="mt-4 flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">
              Incremental sync resumes from the last checkpoint.
            </span>
            <Button
              size="sm"
              onClick={handleSync}
              disabled={syncGitHub.isPending || !github.token_configured}
            >
              {syncGitHub.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Syncing...
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4" />
                  Sync now
                </>
              )}
            </Button>
          </div>

          {!github.token_configured && (
            <p className="mt-3 rounded border border-warning/35 bg-warning/10 p-2.5 text-xs text-foreground">
              Set <code className="font-mono">GITHUB_TOKEN</code> (fine-grained, read-only) and{" "}
              <code className="font-mono">GITHUB_REPOS</code> in <code className="font-mono">.env</code>,
              then restart the API.
            </p>
          )}

          {syncError !== null && (
            <p className="mt-3 rounded border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
              {syncError}
            </p>
          )}

          {github.last_error !== null && (
            <p className="mt-3 rounded border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
              Last sync error: {github.last_error}
            </p>
          )}
        </section>

        {/* Webhook health */}
        <section className="rounded-lg border border-border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Webhook className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-foreground">Webhook health</h2>
            </div>
            <Badge
              variant={
                lastDelivery === null
                  ? "outline"
                  : lastDelivery.signature_valid
                    ? "success"
                    : "destructive"
              }
            >
              {lastDelivery === null
                ? "No deliveries"
                : lastDelivery.signature_valid
                  ? "Signature valid"
                  : "Signature invalid"}
            </Badge>
          </div>

          <dl className="mt-4 text-xs">
            <DetailRow label="Last delivery">
              {lastDelivery !== null ? (
                <span className="tabular-nums">
                  #{lastDelivery.id} · {lastDelivery.source}
                  {lastDelivery.event !== null ? ` · ${lastDelivery.event}` : ""}
                  {lastDelivery.received_at !== null
                    ? ` · ${formatRelativeTime(lastDelivery.received_at)}`
                    : ""}
                </span>
              ) : (
                "No deliveries recorded yet"
              )}
            </DetailRow>
            <DetailRow label="Delivery state">
              {lastDelivery === null ? (
                "—"
              ) : lastDelivery.processed ? (
                "Processed"
              ) : (
                "Queued for processing"
              )}
            </DetailRow>
            <DetailRow label="GITHUB_WEBHOOK_SECRET">
              <Badge variant={data.webhook.github_secret_configured ? "secondary" : "warning"}>
                {data.webhook.github_secret_configured ? "Configured" : "Not configured"}
              </Badge>
            </DetailRow>
            <DetailRow label="WEBHOOK_SECRET">
              <Badge variant={data.webhook.secret_configured ? "secondary" : "warning"}>
                {data.webhook.secret_configured ? "Configured" : "Not configured"}
              </Badge>
            </DetailRow>
          </dl>

          <div className="mt-4 space-y-1.5">
            <label htmlFor="github-webhook-url" className="text-xs font-medium text-foreground">
              GitHub webhook URL
            </label>
            <div className="flex gap-2">
              <input
                id="github-webhook-url"
                type="text"
                readOnly
                value={webhookUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="h-8 min-w-0 flex-1 rounded border border-border bg-background px-2.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void handleCopy();
                }}
                disabled={webhookUrl.length === 0}
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    Copy
                  </>
                )}
              </Button>
            </div>
            {copyError !== null && <p className="text-xs text-destructive">{copyError}</p>}
          </div>

          {!data.webhook.github_secret_configured && (
            <p className="mt-3 rounded border border-warning/35 bg-warning/10 p-2.5 text-xs text-foreground">
              Set <code className="font-mono">GITHUB_WEBHOOK_SECRET</code> in{" "}
              <code className="font-mono">.env</code> and use the same value in GitHub. Deliveries
              are rejected until the signature secret matches.
            </p>
          )}

          <ol className="mt-3 list-decimal space-y-1 pl-4 text-[11px] leading-relaxed text-muted-foreground">
            <li>Open the repository on GitHub and go to Settings → Webhooks → Add webhook.</li>
            <li>Paste the copied URL into the Payload URL field.</li>
            <li>Set Content type to application/json.</li>
            <li>
              Paste the value of <code className="font-mono">GITHUB_WEBHOOK_SECRET</code> into the
              Secret field.
            </li>
            <li>
              Choose individual events: Issues, Pull requests, and Pull request review comments.
            </li>
            <li>Save the webhook. The first delivery then appears here with its signature status.</li>
          </ol>
        </section>

        {/* Slack */}
        <section className="rounded-lg border border-border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Send className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-foreground">Slack</h2>
            </div>
            <Badge variant={data.slack.configured ? "success" : "warning"}>
              {data.slack.configured ? "Configured" : "Not configured"}
            </Badge>
          </div>

          <dl className="mt-4 text-xs">
            <DetailRow label="SLACK_WEBHOOK_URL">
              <Badge variant={data.slack.configured ? "secondary" : "warning"}>
                {data.slack.configured ? "Configured" : "Not configured"}
              </Badge>
            </DetailRow>
            <DetailRow label="Used for">
              Automation run summaries and GitHub triage notifications
            </DetailRow>
          </dl>

          {!data.slack.configured && (
            <p className="mt-3 rounded border border-warning/35 bg-warning/10 p-2.5 text-xs text-foreground">
              Add a Slack incoming webhook URL as <code className="font-mono">SLACK_WEBHOOK_URL</code>{" "}
              in <code className="font-mono">.env</code> and restart the API to enable notifications.
            </p>
          )}

          <div className="mt-4 flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted-foreground">
              Sends one verification message to the configured channel.
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={handleSlackTest}
              disabled={slackTest.isPending || !data.slack.configured}
            >
              {slackTest.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Sending...
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" />
                  Send test message
                </>
              )}
            </Button>
          </div>

          {slackError !== null && (
            <p className="mt-3 rounded border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive">
              {slackError}
            </p>
          )}
        </section>

        {/* LLM */}
        <section className="rounded-lg border border-border bg-card p-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-foreground">LLM</h2>
            </div>
            <Badge variant={data.llm.configured ? "success" : "warning"}>
              {data.llm.configured ? "Configured" : "Not configured"}
            </Badge>
          </div>

          <dl className="mt-4 text-xs">
            <DetailRow label="Model">
              <code className="font-mono text-xs">{data.llm.model}</code>
            </DetailRow>
            <DetailRow label="GROQ_API_KEY">
              <Badge variant={data.llm.configured ? "secondary" : "warning"}>
                {data.llm.configured ? "Configured" : "Not configured"}
              </Badge>
            </DetailRow>
            <DetailRow label="Last call">
              {lastCall !== null ? (
                <span className="inline-flex flex-wrap items-center justify-end gap-2">
                  <Badge variant={lastCall.ok ? "success" : "destructive"}>
                    {lastCall.ok ? "Succeeded" : "Failed"}
                  </Badge>
                  <span className="tabular-nums">{formatRelativeTime(lastCall.at)}</span>
                </span>
              ) : (
                "No calls recorded since the API started"
              )}
            </DetailRow>
          </dl>

          {!data.llm.configured && (
            <p className="mt-3 rounded border border-warning/35 bg-warning/10 p-2.5 text-xs text-foreground">
              Set <code className="font-mono">GROQ_API_KEY</code> in{" "}
              <code className="font-mono">.env</code> and restart the API to enable cluster
              labeling and the agent.
            </p>
          )}

          <p className="mt-3 flex items-start gap-2 text-[11px] text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Last-call status is tracked in memory and resets when the API restarts.
          </p>
        </section>

        {/* Recorded mode */}
        <section className="rounded-lg border border-border bg-card p-5 lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-2">
              <History className="mt-0.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-foreground">Recorded mode</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  When a live GitHub or Groq call fails, cached responses are replayed so the demo
                  keeps working. GitHub writes and Slack delivery are paused while this is active.
                </p>
              </div>
            </div>
            <span
              className={cn(
                "rounded border px-1.5 py-0.5 text-xs font-medium",
                data.demo.recorded_mode
                  ? "border-warning/35 bg-warning/10 text-warning"
                  : "border-border bg-secondary text-muted-foreground"
              )}
            >
              {data.demo.recorded_mode ? "Active" : "Standby"}
            </span>
          </div>

          <p className="mt-3 text-[11px] text-muted-foreground">
            Fallback is {data.demo.fallback_enabled ? "enabled" : "disabled"} by{" "}
            <code className="mr-1 font-mono">DEMO_RECORDED_FALLBACK</code>. Cache lives in
            <code className="mx-1 font-mono">data/demo-cache</code>; restarting the API clears the
            banner.
          </p>
          {data.demo.reasons.length > 0 && (
            <ul className="mt-2 space-y-1 border-t border-border pt-2 text-[11px] text-muted-foreground">
              {data.demo.reasons.slice(0, 3).map((reason, idx) => (
                <li key={`${reason.source}-${idx}`} className="tabular-nums">
                  <span className="font-medium text-foreground">{reason.source}</span>{" "}
                  {reason.detail} at {reason.at}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* DRY_RUN */}
        <section className="rounded-lg border border-border bg-card p-5 lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-2">
              <FlaskConical className="mt-0.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-foreground">DRY_RUN</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  When enabled, GitHub auto-triage logs intended labels, comments, and Slack
                  messages without mutating GitHub or posting to Slack.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span
                role="switch"
                aria-checked={data.dry_run}
                aria-disabled="true"
                aria-label={`DRY_RUN is ${data.dry_run ? "enabled" : "disabled"}`}
                className={cn(
                  "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border",
                  data.dry_run ? "border-primary/40 bg-primary/80" : "border-border bg-secondary"
                )}
              >
                <span
                  className={cn(
                    "absolute h-3.5 w-3.5 rounded-full bg-background transition-transform",
                    data.dry_run ? "translate-x-[18px]" : "translate-x-[3px]"
                  )}
                />
              </span>
              <span className="text-xs font-medium text-foreground">
                {data.dry_run ? "Enabled" : "Disabled"}
              </span>
            </div>
          </div>

          <p className="mt-3 text-[11px] text-muted-foreground">
            Read from the API's <code className="font-mono">DRY_RUN</code> environment variable on
            startup. To change it, update <code className="font-mono">.env</code> and restart the
            API.
          </p>
        </section>
      </div>
    </div>
  );
}
