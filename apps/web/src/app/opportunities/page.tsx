"use client";

import { useMemo, useState } from "react";
import { EaseDots } from "@/components/ease-dots";
import { EmptyStateCard } from "@/components/empty-state";
import { FrequencySparkline } from "@/components/frequency-sparkline";
import { PanelListSkeleton } from "@/components/loading-skeletons";
import { LowConfidenceBanner } from "@/components/low-confidence-banner";
import { MetricMarker } from "@/components/metric-provenance";
import { OpportunityDetailDrawer } from "@/components/opportunity-detail-drawer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { OpportunityItem } from "@/lib/api/schemas";
import {
  useActivitiesQuery,
  useDataQualityQuery,
  useLatestAnalysisRunQuery,
  useOpportunitiesQuery,
  useRunAnalysisMutation
} from "@/lib/query/hooks";
import { cn, formatHours } from "@/lib/utils";

type SortKey = "rank" | "weekly_hours" | "estimated_savings" | "ease_score";

function sortOpportunities(items: readonly OpportunityItem[], sortBy: SortKey): OpportunityItem[] {
  const copy = [...items];
  switch (sortBy) {
    case "rank":
      return copy.sort((a, b) => a.rank - b.rank);
    case "weekly_hours":
      return copy.sort(
        (a, b) => b.cluster.weekly_hours - a.cluster.weekly_hours || a.rank - b.rank
      );
    case "estimated_savings":
      return copy.sort(
        (a, b) =>
          b.estimated_weekly_savings_hours - a.estimated_weekly_savings_hours || a.rank - b.rank
      );
    case "ease_score":
      return copy.sort((a, b) => b.cluster.ease_score - a.cluster.ease_score || a.rank - b.rank);
  }
}

export default function OpportunitiesPage(): JSX.Element {
  const [selectedTeam, setSelectedTeam] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortKey>("rank");
  const [selectedOppId, setSelectedOppId] = useState<number | null>(null);

  const activitiesQuery = useActivitiesQuery({ page: 1, limit: 1 });
  const dataQualityQuery = useDataQualityQuery();
  const latestRunQuery = useLatestAnalysisRunQuery();
  const allOpportunitiesQuery = useOpportunitiesQuery();
  const teamFilteredQuery = useOpportunitiesQuery(
    selectedTeam === "all" ? undefined : { team: selectedTeam }
  );
  const runAnalysis = useRunAnalysisMutation();

  const availableTeams = useMemo(() => {
    const teamSet = new Set<string>();
    for (const item of allOpportunitiesQuery.data?.items ?? []) {
      for (const team of item.teams) {
        teamSet.add(team);
      }
    }
    return Array.from(teamSet).sort();
  }, [allOpportunitiesQuery.data]);

  const activeItems = useMemo(() => {
    const source =
      selectedTeam === "all"
        ? (allOpportunitiesQuery.data?.items ?? [])
        : (teamFilteredQuery.data?.items ?? []);
    return sortOpportunities(source, sortBy);
  }, [selectedTeam, sortBy, allOpportunitiesQuery.data, teamFilteredQuery.data]);

  const selectedOpportunity = useMemo(
    () =>
      selectedOppId !== null
        ? (activeItems.find((item) => item.id === selectedOppId) ??
          allOpportunitiesQuery.data?.items.find((item) => item.id === selectedOppId) ??
          null)
        : null,
    [selectedOppId, activeItems, allOpportunitiesQuery.data]
  );

  if (
    allOpportunitiesQuery.isLoading ||
    activitiesQuery.isLoading ||
    (selectedTeam !== "all" && teamFilteredQuery.isLoading)
  ) {
    return <PanelListSkeleton rows={6} />;
  }

  if (allOpportunitiesQuery.isError) {
    return (
      <div className="border-y border-destructive/40 py-8">
        <h2 className="text-base font-semibold text-destructive">
          Failed to load ranked opportunities
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Verify the API server is running on port 4000 and refresh the page.
        </p>
      </div>
    );
  }

  const totalActivities = activitiesQuery.data?.total ?? 0;
  const totalUnfilteredOpps = allOpportunitiesQuery.data?.total ?? 0;

  if (totalUnfilteredOpps === 0) {
    return (
      <EmptyStateCard
        title={
          totalActivities === 0
            ? "No analysis yet"
            : `${totalActivities} activities ready to analyze`
        }
        description={
          totalActivities === 0
            ? "Load sample data to see ranked opportunities, or import a CSV or JSON activity log."
            : "Run analysis to cluster repetitive tasks and score workflow candidates."
        }
        {...(totalActivities > 0
          ? {
              secondaryAction: {
                label: "Run analysis",
                onClick: () => runAnalysis.mutate(),
                loading: runAnalysis.isPending
              }
            }
          : {})}
      />
    );
  }

  const runProgress = latestRunQuery.data?.params.progress;
  const lowConfidenceCount =
    runProgress?.lowConfidence && runProgress.eligibleActivitiesCount > 0
      ? runProgress.eligibleActivitiesCount
      : totalActivities;
  const showLowConfidence =
    totalActivities > 0 &&
    ((dataQualityQuery.data?.low_confidence ?? totalActivities < 40) ||
      runProgress?.lowConfidence === true);

  return (
    <div className="space-y-4">
      {showLowConfidence && (
        <LowConfidenceBanner
          count={lowConfidenceCount}
          threshold={dataQualityQuery.data?.low_confidence_threshold ?? 40}
          customMessage={
            runProgress?.lowConfidenceWarning ?? dataQualityQuery.data?.warning ?? null
          }
        />
      )}

      {/* Filter and sort strip */}
      <div className="flex flex-col justify-between gap-3 pb-1 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1.5 text-xs text-muted-foreground">Team:</span>
          <Button
            size="sm"
            variant={selectedTeam === "all" ? "secondary" : "ghost"}
            className={cn(selectedTeam === "all" && "border border-border font-medium")}
            onClick={() => setSelectedTeam("all")}
          >
            All ({totalUnfilteredOpps})
          </Button>
          {availableTeams.map((team) => (
            <Button
              key={team}
              size="sm"
              variant={selectedTeam === team ? "secondary" : "ghost"}
              className={cn(selectedTeam === team && "border border-border font-medium")}
              onClick={() => setSelectedTeam(team)}
            >
              {team}
            </Button>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Sort by</span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            aria-label="Sort opportunities"
            className="h-7 rounded border border-border bg-card px-2 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="rank">Rank (overall score)</option>
            <option value="weekly_hours">Hours wasted / week</option>
            <option value="estimated_savings">Estimated hours saved</option>
            <option value="ease_score">Ease score</option>
          </select>
        </label>
      </div>

      {/* Dense aligned table */}
      {activeItems.length === 0 ? (
        <div className="border-y border-border py-8">
          <p className="text-sm text-foreground">
            No candidates match team &ldquo;{selectedTeam}&rdquo;.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => setSelectedTeam("all")}
          >
            Show all teams
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-y border-border text-xs font-medium text-muted-foreground">
                <th className="w-14 py-2.5 pr-3">Rank</th>
                <th className="py-2.5 pr-4">Workflow</th>
                <th className="py-2.5 px-3">Weekly trend</th>
                <th className="py-2.5 px-3 text-right">Wasted / wk</th>
                <th className="py-2.5 px-3">Ease</th>
                <th className="py-2.5 px-3 text-right">Est. saved / wk</th>
                <th className="py-2.5 pl-3">Tools</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border border-b border-border">
              {activeItems.map((opp) => {
                const isSelected = selectedOppId === opp.id;
                const teamLabel =
                  opp.teams.length > 3
                    ? `${opp.teams.slice(0, 2).join(", ")} +${opp.teams.length - 2}`
                    : opp.teams.join(", ");

                return (
                  <tr
                    key={opp.id}
                    onClick={() => setSelectedOppId(opp.id)}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedOppId(opp.id);
                      }
                    }}
                    className={cn(
                      "cursor-pointer transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 focus-visible:outline-none",
                      isSelected && "bg-accent"
                    )}
                  >
                    <td className="py-3 pr-3 align-middle font-medium tabular-nums text-muted-foreground">
                      #{opp.rank}
                    </td>
                    <td className="max-w-[340px] py-3 pr-4 align-middle">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-foreground">
                          {opp.cluster.label}
                        </span>
                        <Badge
                          variant={opp.cluster.status === "automated" ? "default" : "secondary"}
                        >
                          {opp.cluster.status === "automated" ? "Automated" : "Candidate"}
                        </Badge>
                      </div>
                      <p
                        className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground"
                        title={opp.teams.join(", ")}
                      >
                        {teamLabel.length > 0 ? `${teamLabel}, ` : ""}
                        {opp.frequency_per_week.toFixed(1)}/wk, {opp.avg_minutes.toFixed(0)}m avg
                      </p>
                    </td>
                    <td className="py-3 px-3 align-middle">
                      <FrequencySparkline points={opp.weekly_frequency} />
                    </td>
                    <td className="py-3 px-3 text-right align-middle font-medium tabular-nums text-foreground">
                      {formatHours(opp.cluster.weekly_hours)}
                    </td>
                    <td className="py-3 px-3 align-middle">
                      <EaseDots score={opp.cluster.ease_score} />
                    </td>
                    <td className="py-3 px-3 text-right align-middle font-semibold tabular-nums text-saved">
                      {formatHours(opp.estimated_weekly_savings_hours)}
                    </td>
                    <td className="py-3 pl-3 align-middle">
                      <div className="flex flex-wrap gap-1">
                        {opp.tools_involved.slice(0, 3).map((tool) => (
                          <Badge key={tool} variant="outline">
                            {tool}
                          </Badge>
                        ))}
                        {opp.tools_involved.length > 3 && (
                          <Badge variant="outline">+{opp.tools_involved.length - 3}</Badge>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <MetricMarker kind="estimated" />
          <span>
            Durations for GitHub items are derived from open-to-close time; other durations come
            from logged work.
          </span>
          {dataQualityQuery.data?.sample_data.present === true && <MetricMarker kind="sample" />}
        </p>
        </div>
      )}

      <OpportunityDetailDrawer
        opportunity={selectedOpportunity}
        onClose={() => setSelectedOppId(null)}
      />
    </div>
  );
}
