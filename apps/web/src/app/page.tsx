"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { WeeklyTimeseriesChart } from "@/components/charts/weekly-timeseries-chart";
import { DataQualityPanel } from "@/components/data-quality-panel";
import {
  buildWeeklySeriesForReports,
  DateRangeSelector,
  type DateRangePreset
} from "@/components/date-range-selector";
import { EaseDots } from "@/components/ease-dots";
import { EmptyStateCard } from "@/components/empty-state";
import { OverviewDashboardSkeleton } from "@/components/loading-skeletons";
import { LowConfidenceBanner } from "@/components/low-confidence-banner";
import { MetricMarker } from "@/components/metric-provenance";
import { RoiKpiCards } from "@/components/roi-kpi-cards";
import { Badge } from "@/components/ui/badge";
import {
  useActivitiesQuery,
  useDataQualityQuery,
  useLatestAnalysisRunQuery,
  useOpportunitiesQuery,
  useRoiSummaryQuery,
  useSimulateAfterDataMutation
} from "@/lib/query/hooks";
import { cn, formatHours } from "@/lib/utils";

const IS_DEV = process.env.NODE_ENV !== "production";

export default function OverviewPage(): JSX.Element {
  const [dateRange, setDateRange] = useState<DateRangePreset>("all");

  const activitiesQuery = useActivitiesQuery({ page: 1, limit: 5 });
  const dataQualityQuery = useDataQualityQuery();
  const latestRunQuery = useLatestAnalysisRunQuery();
  const opportunitiesQuery = useOpportunitiesQuery();
  const roiQuery = useRoiSummaryQuery();
  const simulateAfter = useSimulateAfterDataMutation();

  const opportunities = useMemo(
    () => opportunitiesQuery.data?.items ?? [],
    [opportunitiesQuery.data]
  );
  const roi = roiQuery.data;
  const roiClusters = useMemo(() => roi?.clusters ?? [], [roi]);

  const weeklyTimeline = useMemo(
    () => buildWeeklySeriesForReports(roiClusters, opportunities, dateRange),
    [roiClusters, opportunities, dateRange]
  );

  const isLoading = activitiesQuery.isLoading || opportunitiesQuery.isLoading || roiQuery.isLoading;

  if (isLoading) {
    return <OverviewDashboardSkeleton />;
  }

  if (activitiesQuery.isError || opportunitiesQuery.isError) {
    return (
      <div className="border-y border-destructive/40 py-8">
        <h2 className="text-base font-semibold text-destructive">Failed to load workspace data</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The API server on port 4000 did not respond. Confirm the backend is running and reload
          this page.
        </p>
      </div>
    );
  }

  const totalActivities = activitiesQuery.data?.total ?? 0;

  if (totalActivities === 0 && opportunities.length === 0) {
    return (
      <EmptyStateCard
        title="No analysis yet"
        description="Load sample data to inspect 12 weeks of work logs, cluster repetitive tasks, and see ranked automation opportunities."
      />
    );
  }

  const topOpportunities = opportunities.slice(0, 5);
  const dataQuality = dataQualityQuery.data;
  const estimatedCount = dataQuality?.estimated_minutes.estimated_count ?? 0;
  const measuredCount = dataQuality?.estimated_minutes.measured_count ?? totalActivities;
  const dataSourceLabel =
    totalActivities === 0
      ? "No activity data yet"
      : estimatedCount === 0
        ? `${measuredCount} logged activities, no estimated durations`
        : `${measuredCount} measured, ${estimatedCount} estimated (GitHub durations are derived from open-to-close time)`;
  const dataSourceKind = totalActivities === 0 ? "no-data" : estimatedCount > 0 ? "estimated" : "measured";
  const runProgress = latestRunQuery.data?.params.progress;
  const lowConfidenceCount =
    runProgress?.lowConfidence && runProgress.eligibleActivitiesCount > 0
      ? runProgress.eligibleActivitiesCount
      : totalActivities;
  const showLowConfidence =
    totalActivities > 0 &&
    ((dataQuality?.low_confidence ?? totalActivities < 40) || runProgress?.lowConfidence === true);

  return (
    <div className="space-y-6">
      {showLowConfidence && (
        <LowConfidenceBanner
          count={lowConfidenceCount}
          threshold={dataQuality?.low_confidence_threshold ?? 40}
          customMessage={runProgress?.lowConfidenceWarning ?? dataQuality?.warning ?? null}
        />
      )}

      {/* Summary counts + window selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums text-muted-foreground">
          <span>
            <strong className="font-semibold text-foreground">{totalActivities}</strong> activities
            logged
          </span>
          <span>
            <strong className="font-semibold text-foreground">{opportunities.length}</strong> ranked{" "}
            {opportunities.length === 1 ? "candidate" : "candidates"}
          </span>
          <span>
            <strong className="font-semibold text-foreground">{roiClusters.length}</strong> deployed
          </span>
        </div>

        <DateRangeSelector value={dateRange} onChange={setDateRange} />
      </div>

      <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            estimatedCount > 0 ? "bg-warning" : "bg-primary"
          )}
          aria-hidden="true"
        />
        <MetricMarker kind={dataSourceKind} />
        <span>
          <strong className="font-medium text-foreground">Data source:</strong> {dataSourceLabel}
        </span>
        {dataQuality?.sample_data.present === true && <MetricMarker kind="sample" />}
      </p>

      {/* Flat 4-column KPI strip */}
      <RoiKpiCards
        roiSummary={roi}
        opportunities={opportunities}
        mode="overview"
        lowConfidence={showLowConfidence}
      />

      {/* Full-width weekly workload timeline */}
      <WeeklyTimeseriesChart
        data={weeklyTimeline.series}
        deployedWeekStarts={weeklyTimeline.deployedWeekStarts}
        hasAfterData={weeklyTimeline.hasAfterData}
        hasDeployments={roiClusters.length > 0}
        containsSampleData={dataQuality?.sample_data.present === true}
        {...(IS_DEV ? { onSimulateAfterData: () => simulateAfter.mutate(undefined) } : {})}
        simulating={simulateAfter.isPending}
      />

      {/* Top candidates ledger table */}
      <section className="space-y-3 border-t border-border pt-6">
        <div className="flex items-baseline justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">Top candidates to automate</h2>
            <p className="text-xs text-muted-foreground">
              Ranked by weekly recurrence, task duration, and implementation ease
            </p>
          </div>
          <Link
            href="/opportunities"
            className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            View all candidates
          </Link>
        </div>

        {topOpportunities.length === 0 ? (
          <div className="border-y border-border py-8 text-sm text-muted-foreground">
            {totalActivities} activities ready for clustering. Click Run analysis in the top bar to
            generate ranked opportunities.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs font-medium text-muted-foreground">
                  <th className="w-12 py-2.5 pr-3">#</th>
                  <th className="py-2.5 pr-4">Workflow</th>
                  <th className="py-2.5 px-3 text-right">Wasted / wk</th>
                  <th className="py-2.5 px-3">Ease</th>
                  <th className="py-2.5 px-3 text-right">Est. saved / wk</th>
                  <th className="py-2.5 pl-3">Tools</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border border-b border-border">
                {topOpportunities.map((opp) => (
                  <tr key={opp.id} className="hover:bg-accent/50">
                    <td className="py-2.5 pr-3 tabular-nums text-muted-foreground">#{opp.rank}</td>
                    <td className="max-w-[360px] py-2.5 pr-4">
                      <div className="flex items-center gap-2">
                        <Link
                          href="/opportunities"
                          className="truncate font-medium text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {opp.cluster.label}
                        </Link>
                        {opp.cluster.status === "automated" && (
                          <Badge variant="default">Automated</Badge>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-foreground">
                      {formatHours(opp.cluster.weekly_hours)}
                    </td>
                    <td className="py-2.5 px-3">
                      <EaseDots score={opp.cluster.ease_score} showLabel={false} />
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold tabular-nums text-saved">
                      {formatHours(opp.estimated_weekly_savings_hours)}
                    </td>
                    <td className="py-2.5 pl-3 text-xs text-muted-foreground">
                      {opp.tools_involved.slice(0, 3).join(", ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {dataQuality !== undefined && <DataQualityPanel dataQuality={dataQuality} />}
    </div>
  );
}
