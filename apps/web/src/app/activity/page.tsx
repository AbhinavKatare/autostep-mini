"use client";

import { ChevronDown, ChevronRight, GitBranch, Loader2 } from "lucide-react";
import { useState } from "react";
import { EmptyStateCard } from "@/components/empty-state";
import { GitHubSyncDialog } from "@/components/github-sync-dialog";
import { MetricMarker } from "@/components/metric-provenance";
import { ImportActivitiesDialog } from "@/components/import-activities-dialog";
import { PanelListSkeleton } from "@/components/loading-skeletons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useActivitiesQuery,
  useAutomationRunsQuery,
  useAutomationsQuery,
  useCrmLeadsQuery,
  useDeployAutomationMutation,
  useLoadSampleDataMutation,
  useSendTestWebhookMutation,
  useWebhookEventsQuery
} from "@/lib/query/hooks";
import { cn, formatRelativeTime } from "@/lib/utils";

const POLL_INTERVAL_MS = 3_000;

function isSimulatedPayload(payload: unknown): boolean {
  return (
    typeof payload === "object" &&
    payload !== null &&
    (payload as { readonly simulated?: unknown }).simulated === true
  );
}

function isSampleActivity(item: { readonly id: string; readonly title: string }): boolean {
  return (
    item.id.startsWith("act_sim_") ||
    /^act_\d{4}$/.test(item.id) ||
    item.title.includes("[Illustrative]")
  );
}

interface ParsedWebhookResult {
  readonly status: string;
  readonly summary: string;
  readonly variant: "default" | "warning" | "destructive" | "secondary" | "outline";
}

function summarizeWebhookResult(
  processedAt: string | null,
  signatureValid: boolean,
  result: unknown
): ParsedWebhookResult {
  if (!signatureValid) {
    const reason =
      typeof result === "object" && result !== null && "message" in result
        ? String((result as { readonly message?: unknown }).message ?? "Rejected")
        : "Signature or timestamp verification failed";
    return { status: "Rejected", summary: reason, variant: "destructive" };
  }

  if (processedAt === null || result === null) {
    return { status: "Queued", summary: "Queued for dispatch", variant: "outline" };
  }

  if (typeof result !== "object" || Array.isArray(result)) {
    return { status: "Processed", summary: String(result), variant: "secondary" };
  }

  const obj = result as Record<string, unknown>;
  const rawStatus = typeof obj["status"] === "string" ? obj["status"] : "processed";

  if (rawStatus === "handled") {
    const ghEvent = typeof obj["event"] === "string" ? obj["event"] : "webhook";
    const action = typeof obj["action"] === "string" ? `.${obj["action"]}` : "";
    const repo = typeof obj["repository"] === "string" ? ` on ${obj["repository"]}` : "";
    return {
      status: "Handled",
      summary: `GitHub ${ghEvent}${action}${repo}`,
      variant: "default"
    };
  }

  if (rawStatus === "duplicate_ignored") {
    const dupOf =
      obj["duplicate_of_event_id"] !== undefined
        ? ` (#${String(obj["duplicate_of_event_id"])})`
        : "";
    return {
      status: "Duplicate",
      summary: `Duplicate delivery ignored${dupOf}`,
      variant: "warning"
    };
  }

  if (rawStatus === "ignored") {
    return {
      status: "Ignored",
      summary: typeof obj["reason"] === "string" ? obj["reason"] : "Unsupported event ignored",
      variant: "secondary"
    };
  }

  if (rawStatus === "no_matching_automations") {
    return {
      status: "No match",
      summary: "Verified signature, but no enabled automation matched this source.",
      variant: "warning"
    };
  }

  if (rawStatus === "failed") {
    return {
      status: "Failed",
      summary: typeof obj["error"] === "string" ? obj["error"] : "Dispatch failed",
      variant: "destructive"
    };
  }

  const dispatches = obj["dispatches"];
  if (Array.isArray(dispatches) && dispatches.length > 0) {
    const first = dispatches[0];
    if (typeof first === "object" && first !== null) {
      const d = first as Record<string, unknown>;
      const dispatchStatus = typeof d["status"] === "string" ? d["status"] : rawStatus;
      const details =
        typeof d["details"] === "object" && d["details"] !== null
          ? (d["details"] as Record<string, unknown>)
          : undefined;
      const email = details?.["email"] ? String(details["email"]) : undefined;
      const mins =
        details?.["minutes_saved"] !== undefined ? `${details["minutes_saved"]}m saved` : undefined;
      const slackMode = details?.["slack_mode"]
        ? `Slack ${String(details["slack_mode"])}`
        : undefined;
      const reason = details?.["reason"] ? String(details["reason"]) : undefined;

      if (dispatchStatus === "executed") {
        const parts = [email ? `Lead ${email}` : "Automation executed", mins, slackMode].filter(
          (p): p is string => p !== undefined
        );
        return { status: "Executed", summary: parts.join(", "), variant: "default" };
      }

      if (dispatchStatus === "duplicate_skipped") {
        return {
          status: "Duplicate",
          summary: reason ?? (email ? `Duplicate skipped for ${email}` : "Duplicate skipped"),
          variant: "warning"
        };
      }

      if (dispatchStatus === "failed") {
        return {
          status: "Failed",
          summary: reason ?? "Handler execution failed",
          variant: "destructive"
        };
      }
    }
  }

  return { status: rawStatus, summary: "Webhook processed", variant: "secondary" };
}

export default function ActivityPage(): JSX.Element {
  const [importOpen, setImportOpen] = useState(false);
  const [githubSyncOpen, setGithubSyncOpen] = useState(false);
  const [pollingEnabled, setPollingEnabled] = useState(true);
  const [expandedEventIds, setExpandedEventIds] = useState<ReadonlySet<number>>(new Set());

  const pollOpt = pollingEnabled ? { refetchIntervalMs: POLL_INTERVAL_MS } : undefined;

  const webhooksQuery = useWebhookEventsQuery(25, pollOpt);
  const runsQuery = useAutomationRunsQuery(15, pollOpt);
  const leadsQuery = useCrmLeadsQuery(15, pollOpt);
  const automationsQuery = useAutomationsQuery();
  const activitiesQuery = useActivitiesQuery({ page: 1, limit: 8 });

  const sendTestWebhook = useSendTestWebhookMutation();
  const deployAutomation = useDeployAutomationMutation();
  const loadSample = useLoadSampleDataMutation();

  const toggleEventExpanded = (id: number): void => {
    setExpandedEventIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  if (
    webhooksQuery.isLoading &&
    runsQuery.isLoading &&
    leadsQuery.isLoading &&
    activitiesQuery.isLoading
  ) {
    return <PanelListSkeleton rows={6} />;
  }

  const webhookEvents = webhooksQuery.data?.items ?? [];
  const runs = runsQuery.data?.items ?? [];
  const leads = leadsQuery.data?.items ?? [];
  const activities = activitiesQuery.data?.items ?? [];
  const hasEnabledAutomation = (automationsQuery.data?.items ?? []).some((a) => a.enabled);

  return (
    <div className="space-y-6">
      {/* Flat control bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                pollingEnabled ? "bg-primary" : "bg-muted-foreground"
              )}
            />
            {pollingEnabled ? "Polling every 3s" : "Polling paused"}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setPollingEnabled((prev) => !prev)}>
            {pollingEnabled ? "Pause" : "Resume"}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setGithubSyncOpen(true)}>
            <GitBranch className="h-4 w-4" aria-hidden="true" />
            Sync GitHub
          </Button>

          <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
            Import CSV or JSON
          </Button>

          <Button
            size="sm"
            onClick={() => sendTestWebhook.mutate(undefined)}
            disabled={sendTestWebhook.isPending}
          >
            {sendTestWebhook.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sending...
              </>
            ) : (
              "Send test webhook"
            )}
          </Button>
        </div>
      </div>

      {/* Warning when no automation is listening */}
      {!automationsQuery.isLoading && !hasEnabledAutomation && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-warning/35 bg-warning/10 px-4 py-2.5 text-xs">
          <span className="text-warning">
            No active automation is deployed. Deploy an automation first so test webhooks write CRM
            leads and record time saved.
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={deployAutomation.isPending}
            onClick={() => deployAutomation.mutate(undefined)}
          >
            {deployAutomation.isPending ? "Deploying..." : "Deploy automation"}
          </Button>
        </div>
      )}

      {/* Split layout: Webhook audit log + CRM / Work logs */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <section className="space-y-3 lg:col-span-7">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-foreground">Webhook events</h2>
              <p className="text-xs text-muted-foreground">
                Signed incoming webhook deliveries ({webhookEvents.length} shown)
              </p>
            </div>
            {webhooksQuery.isFetching && (
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
            )}
          </div>

          {webhookEvents.length === 0 ? (
            <div className="border-y border-border py-8 text-sm text-muted-foreground">
              No webhook events recorded yet. Click Send test webhook above to sign and dispatch a
              sample lead payload.
            </div>
          ) : (
            <div className="divide-y divide-border border-y border-border">
              {webhookEvents.map((ev) => {
                const parsed = summarizeWebhookResult(
                  ev.processed_at,
                  ev.signature_valid,
                  ev.result
                );
                const expanded = expandedEventIds.has(ev.id);

                return (
                  <div key={ev.id}>
                    <button
                      type="button"
                      onClick={() => toggleEventExpanded(ev.id)}
                      className="flex w-full items-start justify-between gap-3 py-3 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-mono tabular-nums text-muted-foreground">
                            #{ev.id}
                          </span>
                          <Badge variant="outline">{ev.source}</Badge>
                          {ev.signature_valid ? (
                            <Badge variant="secondary">Valid HMAC</Badge>
                          ) : (
                            <Badge variant="destructive">Invalid HMAC</Badge>
                          )}
                          <Badge variant={parsed.variant}>{parsed.status}</Badge>
                          {isSimulatedPayload(ev.payload) && (
                            <MetricMarker kind="sample" title="Generated by the dev simulator" />
                          )}
                        </div>
                        <p className="truncate text-xs text-foreground">{parsed.summary}</p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 pt-0.5 text-xs tabular-nums text-muted-foreground">
                        <span title={ev.processed_at ?? "Pending"}>
                          {ev.processed_at !== null
                            ? formatRelativeTime(ev.processed_at)
                            : "queued"}
                        </span>
                        {expanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </div>
                    </button>

                    {expanded && (
                      <div className="grid grid-cols-1 gap-3 border-t border-border bg-card p-3 sm:grid-cols-2">
                        <div>
                          <p className="text-xs font-medium text-muted-foreground">Payload</p>
                          <pre className="mt-1 max-h-32 overflow-auto rounded bg-secondary p-2 font-mono text-xs">
                            {JSON.stringify(ev.payload, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <p className="text-xs font-medium text-muted-foreground">
                            Dispatch result
                          </p>
                          <pre className="mt-1 max-h-32 overflow-auto rounded bg-secondary p-2 font-mono text-xs">
                            {JSON.stringify(ev.result, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="space-y-8 lg:col-span-5">
          {/* Synced CRM leads & runs */}
          <section className="space-y-3">
            <div>
              <h2 className="text-base font-semibold text-foreground">Synced CRM leads and runs</h2>
              <p className="text-xs tabular-nums text-muted-foreground">
                {leads.length} leads in CRM, {runs.length} recorded runs
              </p>
            </div>

            {runs.length === 0 && leads.length === 0 ? (
              <div className="border-y border-border py-6 text-xs text-muted-foreground">
                No CRM leads or automation runs yet. Deploy an automation and send a test webhook to
                verify execution.
              </div>
            ) : (
              <div className="divide-y divide-border border-y border-border text-xs">
                {leads.slice(0, 4).map((lead) => (
                  <div key={lead.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{lead.name}</p>
                      <p className="truncate text-muted-foreground">
                        {lead.email}, {lead.company}
                      </p>
                    </div>
                    <Badge variant="outline">CRM #{lead.id}</Badge>
                  </div>
                ))}
                {runs.slice(0, 3).map((run) => (
                  <div
                    key={run.id}
                    className="flex items-center justify-between gap-3 py-2 tabular-nums"
                  >
                    <span className="truncate text-muted-foreground">
                      Run #{run.id} ({run.status}), {formatRelativeTime(run.ran_at)}
                    </span>
                    <span className="shrink-0 font-semibold text-saved">
                      {run.minutes_saved}m saved
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Imported work logs */}
          {activities.length === 0 ? (
            <EmptyStateCard
              title="No work logs loaded yet"
              description="Load sample data or import a CSV or JSON activity file."
              secondaryAction={{
                label: "Import CSV or JSON",
                onClick: () => setImportOpen(true)
              }}
            />
          ) : (
            <section className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-foreground">Recent work logs</h2>
                  <p className="text-xs tabular-nums text-muted-foreground">
                    {activitiesQuery.data?.total ?? 0} total rows stored
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loadSample.isPending}
                  onClick={() => loadSample.mutate()}
                >
                  Load sample data
                </Button>
              </div>

              <div className="divide-y divide-border border-y border-border text-xs">
                {activities.slice(0, 6).map((item) => (
                  <div key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{item.title}</p>
                      <p className="truncate text-muted-foreground">
                        {item.team}, {item.tool_source}, {item.person}
                      </p>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5 font-medium tabular-nums text-foreground">
                      {item.minutes_spent}m
                      {item.minutes_estimated ? (
                        <MetricMarker
                          kind="estimated"
                          title="Duration derived from open-to-close time, not logged work."
                        />
                      ) : null}
                      {isSampleActivity(item) ? <MetricMarker kind="sample" /> : null}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      <ImportActivitiesDialog open={importOpen} onClose={() => setImportOpen(false)} />
      <GitHubSyncDialog open={githubSyncOpen} onClose={() => setGithubSyncOpen(false)} />
    </div>
  );
}
