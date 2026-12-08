"use client";

import { Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AutostepApiError } from "@/lib/api/client";
import type { GitHubSyncResponse } from "@/lib/api/schemas";
import { useGitHubStatusQuery, useSyncGitHubMutation } from "@/lib/query/hooks";
import { formatRelativeTime } from "@/lib/utils";

type GitHubSyncKind = "issues" | "pull_requests" | "review_comments" | "commits";

const SYNC_KIND_OPTIONS: ReadonlyArray<{ readonly id: GitHubSyncKind; readonly label: string }> = [
  { id: "issues", label: "Issues" },
  { id: "pull_requests", label: "Pull requests" },
  { id: "commits", label: "Commits" },
  { id: "review_comments", label: "Review comments" }
];

interface GitHubSyncDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function GitHubSyncDialog({ open, onClose }: GitHubSyncDialogProps): JSX.Element | null {
  const statusQuery = useGitHubStatusQuery();
  const syncMutation = useSyncGitHubMutation();

  const [reposInput, setReposInput] = useState("");
  const [sinceInput, setSinceInput] = useState("");
  const [selectedKinds, setSelectedKinds] = useState<GitHubSyncKind[]>([
    "issues",
    "pull_requests",
    "commits",
    "review_comments"
  ]);
  const [lastResult, setLastResult] = useState<GitHubSyncResponse | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [initializedRepos, setInitializedRepos] = useState(false);

  useEffect(() => {
    if (!open || initializedRepos || statusQuery.data === undefined) {
      return;
    }
    if (statusQuery.data.repos.length > 0) {
      setReposInput(statusQuery.data.repos.join(", "));
    }
    setInitializedRepos(true);
  }, [open, initializedRepos, statusQuery.data]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !syncMutation.isPending) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, syncMutation.isPending, onClose]);

  if (!open) {
    return null;
  }

  const status = statusQuery.data;

  const toggleKind = (kind: GitHubSyncKind): void => {
    setSelectedKinds((prev) => {
      const next = prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind];
      return next.length === 0 ? prev : next;
    });
  };

  const handleSync = (): void => {
    setLocalError(null);
    const repos = reposInput
      .split(",")
      .map((r) => r.trim())
      .filter((r) => r.length > 0);
    const trimmedSince = sinceInput.trim();

    syncMutation.mutate(
      {
        ...(repos.length > 0 ? { repos } : {}),
        ...(trimmedSince.length > 0 ? { since: trimmedSince } : {}),
        kinds: selectedKinds
      },
      {
        onSuccess(res) {
          setLastResult(res);
        },
        onError(error) {
          if (error instanceof AutostepApiError) {
            setLocalError(error.message);
          } else if (error instanceof Error) {
            setLocalError(error.message);
          } else {
            setLocalError("GitHub sync failed.");
          }
        }
      }
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="github-sync-dialog-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-border bg-card p-6 shadow-lg">
        <div className="flex items-start justify-between gap-4 border-b border-border pb-4">
          <div>
            <h2 id="github-sync-dialog-title" className="text-lg font-semibold text-foreground">
              Sync GitHub repositories
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Ingest issues, pull requests, review comments, and commits into activity logs
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={syncMutation.isPending}
            aria-label="Close GitHub sync dialog"
            className="rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          {/* Connector status */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-background px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={status?.token_configured ? "secondary" : "warning"}>
                {status?.token_configured ? "GITHUB_TOKEN set" : "GITHUB_TOKEN missing"}
              </Badge>
              {status?.last_synced_at && (
                <span className="tabular-nums text-muted-foreground">
                  Last sync {formatRelativeTime(status.last_synced_at)}
                </span>
              )}
            </div>
            {status?.rate_limit_remaining !== null &&
              status?.rate_limit_remaining !== undefined && (
                <span className="tabular-nums text-muted-foreground">
                  Rate limit: {status.rate_limit_remaining} left
                </span>
              )}
          </div>

          {!status?.token_configured && !statusQuery.isLoading && (
            <p className="rounded border border-warning/45 bg-warning/10 p-2.5 text-foreground">
              Set <code className="font-mono">GITHUB_TOKEN</code> (fine-grained read-only token) in{" "}
              <code className="font-mono">.env</code> and restart the API before syncing.
            </p>
          )}

          {/* Multi-repo list */}
          <div className="space-y-1.5">
            <label htmlFor="github-repos-input" className="font-medium text-foreground">
              Repositories (comma-separated owner/repo)
            </label>
            <input
              id="github-repos-input"
              type="text"
              placeholder="acme/ops-automation, acme/billing-sync"
              value={reposInput}
              onChange={(e) => setReposInput(e.target.value)}
              className="h-9 w-full rounded border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {/* GitHub item kinds */}
          <div className="space-y-1.5">
            <span className="font-medium text-foreground">Include item types</span>
            <div className="flex flex-wrap gap-2">
              {SYNC_KIND_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-border bg-background px-2.5 py-1.5"
                >
                  <input
                    type="checkbox"
                    checked={selectedKinds.includes(opt.id)}
                    onChange={() => toggleKind(opt.id)}
                    className="accent-primary"
                  />
                  <span className="text-foreground">{opt.label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Optional since override */}
          <div className="space-y-1.5">
            <label htmlFor="github-since-input" className="font-medium text-foreground">
              Incremental since override (optional ISO-8601)
            </label>
            <input
              id="github-since-input"
              type="text"
              placeholder="Leave blank to resume from last sync checkpoint"
              value={sinceInput}
              onChange={(e) => setSinceInput(e.target.value)}
              className="h-9 w-full rounded border border-border bg-background px-3 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          {localError !== null && (
            <div className="rounded border border-destructive/40 bg-destructive/10 p-3 text-destructive">
              {localError}
            </div>
          )}

          {lastResult !== null && (
            <div className="space-y-2 rounded border border-border bg-background p-3">
              <p className="font-medium tabular-nums text-foreground">
                Fetched {lastResult.fetched} items, inserted {lastResult.inserted} (
                {lastResult.skipped} duplicates skipped)
              </p>
              <div className="divide-y divide-border border-t border-border">
                {lastResult.breakdown.map((row) => (
                  <div
                    key={row.repo}
                    className="flex items-center justify-between gap-2 py-1.5 tabular-nums text-muted-foreground"
                  >
                    <span className="truncate font-medium text-foreground">{row.repo}</span>
                    <span>
                      {row.issues} issues, {row.pull_requests} PRs, {row.commits} commits,{" "}
                      {row.review_comments} reviews
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t border-border pt-4">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClose}
            disabled={syncMutation.isPending}
          >
            Close
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleSync}
            disabled={syncMutation.isPending || !status?.token_configured}
          >
            {syncMutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Syncing...
              </>
            ) : (
              "Sync repositories"
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
