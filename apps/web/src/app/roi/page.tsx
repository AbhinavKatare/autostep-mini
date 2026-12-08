"use client";

import { Loader2 } from "lucide-react";
import { useMemo, useState } from "react";
import { BeforeAfterBarChart } from "@/components/charts/before-after-bar-chart";
import { SavingsByTeamChart } from "@/components/charts/savings-by-team-chart";
import { WeeklyTimeseriesChart } from "@/components/charts/weekly-timeseries-chart";
import {
  buildSavingsByTeam,
  buildWeeklySeriesForReports,
  DateRangeSelector,
  type DateRangePreset
} from "@/components/date-range-selector";
import { EmptyStateCard } from "@/components/empty-state";
import { KpiGridSkeleton, PanelListSkeleton } from "@/components/loading-skeletons";
import { LowConfidenceBanner } from "@/components/low-confidence-banner";
import { MetricMarker } from "@/components/metric-provenance";
import { RoiKpiCards } from "@/components/roi-kpi-cards";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  useActivitiesQuery,
  useDataQualityQuery,
  useDeployAutomationMutation,
  useOpportunitiesQuery,
  useRoiSummaryQuery,
  useRunAnalysisMutation,
  useSimulateAfterDataMutation
} from "@/lib/query/hooks";
import { formatCurrency, formatHours } from "@/lib/utils";

const IS_DEV = process.env.NODE_ENV !== "production";

export default function RoiPage(): JSX.Element {
  const [dateRange, setDateRange] = useState<DateRangePreset>("all");
  const [selectedClusterId, setSelectedClusterId] = useState<number | "all">("all");

  const activitiesQuery = useActivitiesQuery({ page: 1, limit: 1 });
  const dataQualityQuery = useDataQualityQuery();
  const roiQuery = useRoiSummaryQuery();
  const opportunitiesQuery = useOpportunitiesQuery();
  const runAnalysis = useRunAnalysisMutation();
  const deployMutation = useDeployAutomationMutation();
  const simulateAfter = useSimulateAfterDataMutation();

  const summary = roiQuery.data;
  const opportunities = useMemo(
    () => opportunitiesQuery.data?.items ?? [],
    [opportunitiesQuery.data]
  );

  const visibleClusters = useMemo(() => {
    const allClusters = summary?.clusters ?? [];
    if (selectedClusterId === "all") {
      return allClusters;
    }
    return allClusters.filter((c) => c.cluster.id === selectedClusterId);
  }, [summary, selectedClusterId]);

  const weeklyTimeline = useMemo(
    () => buildWeeklySeriesForReports(visibleClusters, opportunities, dateRange),
    [visibleClusters, opportunities, dateRange]
  );

  const teamSavings = useMemo(
    () => buildSavingsByTeam(opportunities, summary),
    [opportunities, summary]
  );

  if (roiQuery.isLoading || opportunitiesQuery.isLoading || activitiesQuery.isLoading) {
    return (
      <div className="space-y-8">
        <KpiGridSkeleton />
        <PanelListSkeleton rows={4} />
      </div>
    );
  }

  if (roiQuery.isError) {
    return (
      <div className="border-y border-destructive/40 py-8">
        <h2 className="text-base font-semibold text-destructive">Failed to load ROI report</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Confirm the API server is running on port 4000 and refresh the page.
        </p>
      </div>
    );
  }

  const totalActivities = activitiesQuery.data?.total ?? 0;

  if (!summary || summary.total_clusters_automated === 0) {
    if (opportunities.length > 0) {
      return (
        <div className="border-y border-border py-10">
          <h2 className="text-base font-semibold text-foreground">No automations deployed yet</h2>
          <p className="mt-1 max-w-xl text-sm text-muted-foreground">
            {opportunities.length} ranked workflow candidates are ready. Deploy the top candidate to
            record baseline hours and measure realized time saved.
          </p>
          <div className="mt-4">
            <Button
              onClick={() => deployMutation.mutate(undefined)}
              disabled={deployMutation.isPending}
            >
              {deployMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Deploying...
                </>
              ) : (
                "Deploy automation"
              )}
            </Button>
          </div>
        </div>
      );
    }

    return (
      <EmptyStateCard
        title={totalActivities === 0 ? "No ROI data yet" : "No ranked workflows yet"}
        description={
          totalActivities === 0
            ? "Load sample data, run analysis, and deploy an automation to measure before and after weekly hours."
            : "Run analysis on loaded activities, then deploy an automation to track realized savings."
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

  const targetSimClusterId =
    selectedClusterId === "all" ? summary.clusters[0]?.cluster.id : selectedClusterId;
  const hasSimulatedData =
    dataQualityQuery.data?.sample_data.present === true ||
    summary.clusters.some((item) => item.automation?.type === "simulated_workflow");
  const hasMeasuredAfter = summary.clusters.some(
    (item) => item.metrics.executed_runs > 0 && item.metrics.after_weeks_with_activity > 0
  );

  return (
    <div className="space-y-6">
      {totalActivities > 0 && totalActivities < 40 && (
        <LowConfidenceBanner count={totalActivities} threshold={40} />
      )}
      {/* Top filter + time window bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>Workflow</span>
            <select
              value={selectedClusterId}
              onChange={(e) => {
                const val = e.target.value;
                setSelectedClusterId(val === "all" ? "all" : Number(val));
              }}
              aria-label="Select deployed workflow"
              className="h-7 rounded border border-border bg-card px-2.5 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="all">All deployed ({summary.clusters.length})</option>
              {summary.clusters.map((item) => (
                <option key={item.cluster.id} value={item.cluster.id}>
                  {item.cluster.label}
                </option>
              ))}
            </select>
          </label>

          {IS_DEV && !weeklyTimeline.hasAfterData && targetSimClusterId !== undefined && (
            <Button
              size="sm"
              variant="outline"
              disabled={simulateAfter.isPending}
              onClick={() => simulateAfter.mutate({ cluster_id: targetSimClusterId })}
            >
              {simulateAfter.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Simulating...
                </>
              ) : (
                "Simulate illustrative after-data (dev)"
              )}
            </Button>
          )}
        </div>

        <DateRangeSelector value={dateRange} onChange={setDateRange} />
      </div>

      {/* Measured run telemetry & confidence bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <Badge
            variant={
              summary.confidence.level === "high" || summary.confidence.level === "medium"
                ? "secondary"
                : "warning"
            }
          >
            Confidence: {summary.confidence.level}
          </Badge>
          {hasSimulatedData && (
            <MetricMarker
              kind="sample"
              title="Includes illustrative post-deployment data from the dev simulator."
            />
          )}
          <span className="text-muted-foreground">{summary.confidence.reason}</span>
        </div>
        <div className="flex flex-wrap items-center gap-4 tabular-nums text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <strong className="font-medium text-foreground">{summary.runs_per_week}</strong> runs/wk
            <MetricMarker
              kind={
                summary.data_sources["runs_per_week"] === "measured" ? "measured" : "estimated"
              }
            />
          </span>
          <span className="flex items-center gap-1.5">
            <strong className="font-medium text-foreground">
              {Math.round(summary.success_rate * 100)}%
            </strong>{" "}
            success
            <MetricMarker
              kind={
                summary.data_sources["success_rate"] === "measured" ? "measured" : "estimated"
              }
            />
          </span>
          <span className="flex items-center gap-1.5">
            {summary.avg_processing_time_ms !== null ? (
              <>
                <strong className="font-medium text-foreground">
                  {summary.avg_processing_time_ms}ms
                </strong>{" "}
                avg duration
              </>
            ) : (
              <MetricMarker kind="no-data" />
            )}
          </span>
        </div>
      </div>

      {/* Flat 4-column KPI strip */}
      <RoiKpiCards
        roiSummary={summary}
        opportunities={opportunities}
        mode="roi"
        lowConfidence={totalActivities > 0 && totalActivities < 40}
      />

      {/* Hero visual: Before vs after weekly hours */}
      <BeforeAfterBarChart
        clusters={visibleClusters}
        containsSampleData={hasSimulatedData}
        {...(IS_DEV && targetSimClusterId !== undefined
          ? {
              onSimulateAfterData: () => simulateAfter.mutate({ cluster_id: targetSimClusterId })
            }
          : {})}
        simulating={simulateAfter.isPending}
      />

      {/* Weekly workload timeline with vertical deployment marker */}
      <div className="border-t border-border pt-6">
        <WeeklyTimeseriesChart
          data={weeklyTimeline.series}
          deployedWeekStarts={weeklyTimeline.deployedWeekStarts}
          hasAfterData={weeklyTimeline.hasAfterData}
          hasDeployments={visibleClusters.length > 0}
          containsSampleData={hasSimulatedData}
          {...(IS_DEV && targetSimClusterId !== undefined
            ? {
                onSimulateAfterData: () => simulateAfter.mutate({ cluster_id: targetSimClusterId })
              }
            : {})}
          simulating={simulateAfter.isPending}
        />
      </div>

      {/* Bottom split: Deployed workflows table + Hours saved by team */}
      <div className="grid grid-cols-1 gap-8 border-t border-border pt-6 lg:grid-cols-12">
        <section className="space-y-3 lg:col-span-7">
          <div>
            <h2 className="text-base font-semibold text-foreground">Deployed workflows</h2>
            <p className="text-xs text-muted-foreground">
              Before and after weekly hours, automated runs, and annualized impact
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-y border-border text-xs font-medium text-muted-foreground">
                  <th className="py-2 pr-3">Workflow</th>
                  <th className="py-2 px-2.5 text-right">Before</th>
                  <th className="py-2 px-2.5 text-right">After</th>
                  <th className="py-2 px-2.5 text-right">Saved / wk</th>
                  <th className="py-2 pl-2.5 text-right">Runs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border border-b border-border">
                {visibleClusters.map((item) => {
                  const hasAfter = item.metrics.has_enough_after_data;
                  const hasRuns = item.metrics.executed_runs > 0;

                  return (
                    <tr key={item.cluster.id}>
                      <td className="max-w-[230px] py-2.5 pr-3">
                        <p className="truncate font-medium text-foreground">{item.cluster.label}</p>
                        <p className="text-xs tabular-nums text-muted-foreground">
                          {hasRuns
                            ? `${formatCurrency(item.metrics.annualized_savings)}/yr (est.), ${item.metrics.roi.toFixed(1)}x ROI, ${Math.round(item.metrics.success_rate * 100)}% ok`
                            : "Waiting for automation runs"}
                        </p>
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums text-muted-foreground">
                        {formatHours(item.metrics.before_weekly_hours)}
                      </td>
                      <td className="py-2.5 px-2.5 text-right tabular-nums text-foreground">
                        {hasAfter ? (
                          formatHours(item.metrics.after_weekly_hours)
                        ) : (
                          <Badge variant="warning">Not enough data yet</Badge>
                        )}
                      </td>
                      <td className="py-2.5 px-2.5 text-right font-semibold tabular-nums text-saved">
                        {hasAfter && hasRuns ? (
                          formatHours(item.metrics.weekly_hours_saved)
                        ) : (
                          <MetricMarker kind="no-data" />
                        )}
                      </td>
                      <td className="py-2.5 pl-2.5 text-right tabular-nums text-foreground">
                        {item.metrics.automated_runs}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <div className="lg:col-span-5">
          <SavingsByTeamChart
            data={teamSavings}
            subtitle={
              hasMeasuredAfter
                ? "Weekly hours saved measured from post-deployment weeks, by department"
                : "Estimated weekly hours saved from ranked candidates, by department"
            }
          />
        </div>
      </div>
    </div>
  );
}
