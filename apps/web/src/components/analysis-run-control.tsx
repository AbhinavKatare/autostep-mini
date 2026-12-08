"use client";

import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { AnalysisRun, AnalysisStage } from "@/lib/api/schemas";
import {
  queryKeys,
  useAnalysisRunQuery,
  useDataQualityQuery,
  useLatestAnalysisRunQuery,
  useRunAnalysisMutation
} from "@/lib/query/hooks";
import { toast } from "@/lib/toast-bus";

type GitHubKind = "issue" | "pr" | "review_comment" | "commit";

const GITHUB_KIND_OPTIONS: ReadonlyArray<{ readonly id: GitHubKind; readonly label: string }> = [
  { id: "issue", label: "Issues" },
  { id: "pr", label: "Pull requests" },
  { id: "commit", label: "Commits" },
  { id: "review_comment", label: "Review comments" }
];

const STAGE_LABEL: Readonly<Record<AnalysisStage, string>> = {
  queued: "Queued",
  embedding: "Embedding",
  clustering: "Clustering",
  saving: "Saving clusters",
  labeling: "Labeling",
  ranking: "Ranking",
  completed: "Completed",
  failed: "Failed"
};

function computeProgressPercent(run: AnalysisRun): number {
  if (run.status === "completed" || run.status === "failed") return 100;

  const progress = run.params.progress;
  if (progress === undefined) {
    return 10;
  }

  switch (progress.stage) {
    case "queued":
      return 10;
    case "embedding": {
      if (progress.missingEmbeddingsTotal > 0) {
        const ratio = progress.newlyEmbeddedCount / progress.missingEmbeddingsTotal;
        return Math.round(15 + Math.min(1, Math.max(0, ratio)) * 30);
      }
      return 35;
    }
    case "clustering":
      return 58;
    case "saving":
      return 72;
    case "labeling":
      return 86;
    case "ranking":
      return 94;
    case "completed":
      return 100;
    case "failed":
      return 100;
  }
}

function formatStageLabel(run: AnalysisRun): string {
  const progress = run.params.progress;
  if (progress === undefined) {
    return run.status === "running" ? "Running" : STAGE_LABEL[run.status];
  }
  if (progress.stage === "embedding" && progress.missingEmbeddingsTotal > 0) {
    return `Embedding ${progress.newlyEmbeddedCount}/${progress.missingEmbeddingsTotal}`;
  }
  return STAGE_LABEL[progress.stage];
}

export function AnalysisRunControl(): JSX.Element {
  const queryClient = useQueryClient();
  const [trackedRunId, setTrackedRunId] = useState<number | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [distanceThreshold, setDistanceThreshold] = useState<number>(0.58);
  const [minClusterSize, setMinClusterSize] = useState<number>(15);
  const [selectedTeams, setSelectedTeams] = useState<string[] | null>(null);
  const [selectedSources, setSelectedSources] = useState<string[] | null>(null);
  const [selectedGitHubKinds, setSelectedGitHubKinds] = useState<GitHubKind[]>([
    "issue",
    "pr",
    "commit",
    "review_comment"
  ]);
  const [defaultsSynced, setDefaultsSynced] = useState(false);

  const notifiedRunIds = useRef(new Set<number>());
  const containerRef = useRef<HTMLDivElement>(null);

  const latestRunQuery = useLatestAnalysisRunQuery();
  const runMutation = useRunAnalysisMutation();
  const overallQualityQuery = useDataQualityQuery();

  const availableTeams = useMemo(
    () => (overallQualityQuery.data?.by_team ?? []).map((t) => t.team),
    [overallQualityQuery.data]
  );
  const availableSources = useMemo(
    () => (overallQualityQuery.data?.by_source ?? []).map((s) => s.tool_source),
    [overallQualityQuery.data]
  );

  // Initialize sensible default min_cluster_size when dataset has < 40 items
  useEffect(() => {
    if (defaultsSynced || overallQualityQuery.data === undefined) {
      return;
    }
    if (overallQualityQuery.data.total_activities > 0 && overallQualityQuery.data.low_confidence) {
      const n = overallQualityQuery.data.total_activities;
      setMinClusterSize(Math.max(2, Math.min(4, Math.floor(n / 5))));
      setDistanceThreshold(0.65);
    }
    setDefaultsSynced(true);
  }, [overallQualityQuery.data, defaultsSynced]);

  const effectiveTeams = useMemo(
    () => selectedTeams ?? availableTeams,
    [selectedTeams, availableTeams]
  );
  const effectiveSources = useMemo(
    () => selectedSources ?? availableSources,
    [selectedSources, availableSources]
  );

  const hasCustomTeams =
    selectedTeams !== null &&
    selectedTeams.length > 0 &&
    selectedTeams.length < availableTeams.length;
  const hasCustomSources =
    selectedSources !== null &&
    selectedSources.length > 0 &&
    selectedSources.length < availableSources.length;
  const hasCustomKinds =
    selectedGitHubKinds.length > 0 && selectedGitHubKinds.length < GITHUB_KIND_OPTIONS.length;

  const scopedQualityParams = useMemo(() => {
    if (!optionsOpen) return undefined;
    return {
      ...(hasCustomTeams && selectedTeams ? { teams: selectedTeams } : {}),
      ...(hasCustomSources && selectedSources ? { sources: selectedSources } : {}),
      ...(hasCustomKinds ? { github_kinds: selectedGitHubKinds } : {})
    };
  }, [
    optionsOpen,
    hasCustomTeams,
    selectedTeams,
    hasCustomSources,
    selectedSources,
    hasCustomKinds,
    selectedGitHubKinds
  ]);

  const scopedQualityQuery = useDataQualityQuery(scopedQualityParams);

  const latestRunningId = latestRunQuery.data?.status === "running" ? latestRunQuery.data.id : null;
  const activeRunId = trackedRunId ?? latestRunningId;
  const activeRunQuery = useAnalysisRunQuery(activeRunId);

  const activeRun =
    activeRunQuery.data ?? (runMutation.data?.id === activeRunId ? runMutation.data : undefined);
  const isRunning = activeRun?.status === "running" || runMutation.isPending;

  useEffect(() => {
    if (activeRun === undefined) {
      return;
    }
    if (activeRun.status === "completed" && !notifiedRunIds.current.has(activeRun.id)) {
      notifiedRunIds.current.add(activeRun.id);
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["opportunities"] }),
        queryClient.invalidateQueries({ queryKey: ["activities"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.roiSummary }),
        queryClient.invalidateQueries({ queryKey: queryKeys.analysisRuns }),
        queryClient.invalidateQueries({ queryKey: ["analysis", "data-quality"] })
      ]);
      const ranked = activeRun.params.progress?.opportunitiesRanked ?? 0;
      const lowConf = activeRun.params.progress?.lowConfidence;
      toast.success(
        "Analysis complete",
        lowConf
          ? `Run #${activeRun.id} ranked ${ranked} opportunities (low-confidence: <40 items).`
          : `Run #${activeRun.id} ranked ${ranked} workflow opportunities.`
      );
    } else if (activeRun.status === "failed" && !notifiedRunIds.current.has(activeRun.id)) {
      notifiedRunIds.current.add(activeRun.id);
      const reason =
        activeRun.params.error ?? "Verify the Python ML service is running on port 8000.";
      toast.error(`Analysis run #${activeRun.id} failed`, reason);
    }
  }, [activeRun, queryClient]);

  useEffect(() => {
    if (!optionsOpen) return;
    const handlePointerDown = (event: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOptionsOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [optionsOpen]);

  const toggleTeam = (team: string): void => {
    const base = selectedTeams ?? availableTeams;
    const next = base.includes(team) ? base.filter((t) => t !== team) : [...base, team];
    if (next.length === 0) return;
    setSelectedTeams(next);
  };

  const toggleSource = (source: string): void => {
    const base = selectedSources ?? availableSources;
    const next = base.includes(source) ? base.filter((s) => s !== source) : [...base, source];
    if (next.length === 0) return;
    setSelectedSources(next);
  };

  const toggleGitHubKind = (kind: GitHubKind): void => {
    setSelectedGitHubKinds((prev) => {
      const next = prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind];
      return next.length === 0 ? prev : next;
    });
  };

  const handleTrigger = (): void => {
    const clampedThreshold = Math.min(1.9, Math.max(0.05, Number(distanceThreshold) || 0.58));
    const clampedMinSize = Math.min(100, Math.max(2, Math.round(Number(minClusterSize) || 2)));

    runMutation.mutate(
      {
        distance_threshold: clampedThreshold,
        min_cluster_size: clampedMinSize,
        ...(hasCustomTeams && selectedTeams ? { teams: selectedTeams } : {}),
        ...(hasCustomSources && selectedSources ? { sources: selectedSources } : {}),
        ...(hasCustomKinds ? { github_kinds: selectedGitHubKinds } : {})
      },
      {
        onSuccess(run) {
          setTrackedRunId(run.id);
          setOptionsOpen(false);
        }
      }
    );
  };

  const progressPct = activeRun !== undefined ? computeProgressPercent(activeRun) : 0;
  const previewCount =
    (optionsOpen
      ? scopedQualityQuery.data?.total_activities
      : overallQualityQuery.data?.total_activities) ?? 0;
  const showGitHubKinds = effectiveSources.includes("GitHub");

  return (
    <div ref={containerRef} className="relative flex items-center gap-2 sm:gap-3">
      {activeRun !== undefined && activeRun.status === "running" && (
        <div className="hidden w-44 flex-col gap-1 sm:flex">
          <div className="flex items-center justify-between text-xs">
            <span className="truncate text-foreground">{formatStageLabel(activeRun)}</span>
            <span className="tabular-nums text-muted-foreground">{progressPct}%</span>
          </div>
          <Progress value={progressPct} />
        </div>
      )}

      {activeRun !== undefined && activeRun.status === "completed" && (
        <span className="hidden text-xs tabular-nums text-muted-foreground lg:inline">
          Run #{activeRun.id} ready
        </span>
      )}

      {activeRun !== undefined && activeRun.status === "failed" && (
        <span className="hidden text-xs tabular-nums text-destructive lg:inline">
          Run #{activeRun.id} failed
        </span>
      )}

      <Button
        type="button"
        variant="outline"
        size="default"
        aria-expanded={optionsOpen}
        aria-label="Clustering and source scope options"
        onClick={() => setOptionsOpen((prev) => !prev)}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">Options</span>
      </Button>

      <Button onClick={handleTrigger} disabled={isRunning} size="default">
        {isRunning ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Running analysis...</span>
          </>
        ) : (
          <span>Run analysis</span>
        )}
      </Button>

      {optionsOpen && (
        <div
          role="dialog"
          aria-label="Analysis clustering and scope options"
          className="absolute right-0 top-11 z-50 w-[340px] rounded-lg border border-border bg-card p-4 text-xs shadow-lg sm:w-[400px]"
        >
          <div className="flex items-center justify-between border-b border-border pb-2.5">
            <div>
              <p className="text-sm font-semibold text-foreground">Clustering &amp; scope</p>
              <p className="text-xs text-muted-foreground">
                Tune thresholds or combine specific repos and sources
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOptionsOpen(false)}
              aria-label="Close analysis options"
              className="rounded p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 space-y-4">
            {/* Presets */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-muted-foreground">Presets:</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setDistanceThreshold(0.58);
                  setMinClusterSize(15);
                }}
              >
                Standard (0.58 / 15)
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setDistanceThreshold(0.68);
                  setMinClusterSize(2);
                }}
              >
                Small repo (0.68 / 2)
              </Button>
            </div>

            {/* Distance threshold */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="distance-threshold-input" className="font-medium text-foreground">
                  Distance threshold
                </label>
                <span className="font-mono tabular-nums text-foreground">
                  {distanceThreshold.toFixed(2)}
                </span>
              </div>
              <input
                id="distance-threshold-input"
                type="range"
                min={0.2}
                max={1.2}
                step={0.02}
                value={distanceThreshold}
                onChange={(e) => setDistanceThreshold(Number(e.target.value))}
                className="w-full accent-primary"
              />
              <p className="text-muted-foreground">
                Cosine linkage cutoff (0.20 strict paraphrases to 1.20 broad themes).
              </p>
            </div>

            {/* Min cluster size */}
            <div className="flex items-center justify-between gap-3">
              <div>
                <label htmlFor="min-cluster-size-input" className="font-medium text-foreground">
                  Min cluster size
                </label>
                <p className="text-muted-foreground">
                  Groups smaller than this become noise (min 2).
                </p>
              </div>
              <input
                id="min-cluster-size-input"
                type="number"
                min={2}
                max={100}
                value={minClusterSize}
                onChange={(e) => setMinClusterSize(Math.max(2, Number(e.target.value) || 2))}
                className="h-8 w-20 rounded border border-border bg-background px-2 text-right font-mono tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            {/* Combine teams / repositories */}
            {availableTeams.length > 0 && (
              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">Repositories &amp; teams</span>
                  {hasCustomTeams && (
                    <button
                      type="button"
                      onClick={() => setSelectedTeams(null)}
                      className="text-primary hover:underline"
                    >
                      Select all
                    </button>
                  )}
                </div>
                <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                  {overallQualityQuery.data?.by_team.map((entry) => {
                    const checked = effectiveTeams.includes(entry.team);
                    return (
                      <label
                        key={entry.team}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-border bg-background px-2 py-1 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTeam(entry.team)}
                          className="accent-primary"
                        />
                        <span className="max-w-[140px] truncate text-foreground">{entry.team}</span>
                        <span className="tabular-nums text-muted-foreground">({entry.count})</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Combine sources */}
            {availableSources.length > 0 && (
              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-foreground">Sources</span>
                  {hasCustomSources && (
                    <button
                      type="button"
                      onClick={() => setSelectedSources(null)}
                      className="text-primary hover:underline"
                    >
                      Select all
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {overallQualityQuery.data?.by_source.map((entry) => {
                    const checked = effectiveSources.includes(entry.tool_source);
                    return (
                      <label
                        key={entry.tool_source}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-border bg-background px-2 py-1 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSource(entry.tool_source)}
                          className="accent-primary"
                        />
                        <span className="text-foreground">{entry.tool_source}</span>
                        <span className="tabular-nums text-muted-foreground">({entry.count})</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* GitHub item kinds */}
            {showGitHubKinds && (
              <div className="space-y-1.5 border-t border-border pt-3">
                <span className="font-medium text-foreground">GitHub item types</span>
                <div className="flex flex-wrap gap-1.5">
                  {GITHUB_KIND_OPTIONS.map((opt) => {
                    const checked = selectedGitHubKinds.includes(opt.id);
                    const count = overallQualityQuery.data?.by_github_kind[opt.id] ?? 0;
                    return (
                      <label
                        key={opt.id}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-border bg-background px-2 py-1 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleGitHubKind(opt.id)}
                          className="accent-primary"
                        />
                        <span className="text-foreground">{opt.label}</span>
                        <span className="tabular-nums text-muted-foreground">({count})</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Scope count + <40 warning */}
            {previewCount > 0 && previewCount < 40 && (
              <div className="flex items-start gap-2 rounded border border-warning/45 bg-warning/10 p-2.5 text-xs">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                <span className="tabular-nums text-foreground">
                  {previewCount} activities match this scope (&lt; 40). Results will be flagged as
                  low-confidence.
                </span>
              </div>
            )}

            <div className="flex items-center justify-between border-t border-border pt-3">
              <span className="tabular-nums text-muted-foreground">
                {previewCount} activities in scope
              </span>
              <Button type="button" size="sm" onClick={handleTrigger} disabled={isRunning}>
                {hasCustomTeams || hasCustomSources || hasCustomKinds
                  ? "Run combined analysis"
                  : "Run with these settings"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
