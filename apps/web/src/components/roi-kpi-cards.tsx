"use client";

import type { OpportunityItem, PortfolioRoiSummary } from "@/lib/api/schemas";
import {
  CalculationPopover,
  MetricMarker,
  type MetricMarkerKind
} from "@/components/metric-provenance";
import { formatCurrency, formatHours } from "@/lib/utils";

export interface RoiKpiCardsProps {
  readonly roiSummary: PortfolioRoiSummary | undefined;
  readonly opportunities: readonly OpportunityItem[];
  readonly mode?: "overview" | "roi";
  readonly lowConfidence?: boolean;
}

function toKind(source: "measured" | "estimated" | undefined): MetricMarkerKind {
  return source === "measured" ? "measured" : "estimated";
}

export function RoiKpiCards({
  roiSummary,
  opportunities,
  mode = "overview",
  lowConfidence = false
}: RoiKpiCardsProps): JSX.Element {
  const hourlyRate = roiSummary?.config.hourly_rate ?? 75;
  const deployedCount = roiSummary?.total_clusters_automated ?? 0;
  const totalRuns = roiSummary?.total_automated_runs ?? 0;
  const hasRealizedRuns = totalRuns > 0;
  const hasEnoughAfterData = roiSummary?.confidence.has_enough_after_data ?? false;
  const sources = roiSummary?.data_sources;

  const projectedWeeklyHours = opportunities.reduce(
    (sum, item) => sum + item.estimated_weekly_savings_hours,
    0
  );
  const projectedAnnualSavings = projectedWeeklyHours * 52 * hourlyRate;

  const reportedWeeklyHours = roiSummary?.total_weekly_hours_saved ?? 0;
  const reportedAnnualSavings = roiSummary?.total_annualized_savings ?? 0;

  // Fall back to labeled projections instead of showing a measured zero before any run exists.
  const weeklyHoursSaved =
    deployedCount > 0 && (hasRealizedRuns || mode === "roi") && reportedWeeklyHours > 0
      ? reportedWeeklyHours
      : projectedWeeklyHours;

  const annualizedSavings =
    deployedCount > 0 && (hasRealizedRuns || mode === "roi") && reportedAnnualSavings > 0
      ? reportedAnnualSavings
      : projectedAnnualSavings;

  const buildCost = roiSummary?.total_build_cost ?? 0;
  const roiMultiple =
    deployedCount > 0 && (hasRealizedRuns || mode === "roi")
      ? (roiSummary?.portfolio_roi ?? 0)
      : buildCost > 0
        ? Math.round((annualizedSavings / buildCost) * 10) / 10
        : opportunities.length > 0
          ? Math.round((projectedAnnualSavings / (hourlyRate * 8 * opportunities.length)) * 10) / 10
          : 0;

  // Nothing has been measured or estimated yet: avoid showing zeros as if they were results.
  const savingsHaveData = hasRealizedRuns || weeklyHoursSaved > 0 || annualizedSavings > 0;

  const weeklyMarker: MetricMarkerKind = hasRealizedRuns
    ? toKind(sources?.["total_weekly_hours_saved"])
    : savingsHaveData
      ? "estimated"
      : "no-data";
  const annualMarker: MetricMarkerKind = hasRealizedRuns
    ? toKind(sources?.["total_annualized_savings"])
    : savingsHaveData
      ? "estimated"
      : "no-data";
  const tasksMarker: MetricMarkerKind = hasRealizedRuns
    ? toKind(sources?.["total_automated_runs"])
    : "no-data";
  const roiMarker: MetricMarkerKind =
    hasRealizedRuns || (deployedCount === 0 && opportunities.length > 0)
      ? toKind(sources?.["portfolio_roi"])
      : "no-data";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {lowConfidence && (
          <MetricMarker
            kind="low-confidence"
            title="Fewer than 40 logged items in scope; rankings may be noisy."
          />
        )}
        <CalculationPopover>
          <p>
            <strong className="font-semibold text-foreground">Hours saved / week:</strong> realized
            hours come from logged automation runs (measured). Before any run exists we show weekly
            task minutes at 80% automation efficiency (estimated).
          </p>
          <p>
            <strong className="font-semibold text-foreground">Annualized value:</strong> weekly
            hours × 52 weeks × the configured hourly rate. Estimated when projected from candidates,
            measured when based on executed runs.
          </p>
          <p>
            <strong className="font-semibold text-foreground">Tasks automated:</strong> executed
            automation runs stored in the database. Shows &ldquo;Not enough data yet&rdquo; until a
            run is recorded.
          </p>
          <p>
            <strong className="font-semibold text-foreground">ROI multiple:</strong> annualized
            value ÷ estimated build cost (build hours × hourly rate). Projections are estimated.
          </p>
        </CalculationPopover>
      </div>

      <section
        aria-label="Key metrics"
        className="grid grid-cols-2 divide-y border-y border-border sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        <div className="py-4 pr-4 sm:pr-6">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Hours saved / week</p>
            {weeklyMarker !== "no-data" && <MetricMarker kind={weeklyMarker} />}
          </div>
          {savingsHaveData ? (
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-saved">
              {formatHours(weeklyHoursSaved)}
            </p>
          ) : (
            <p className="mt-1 text-sm font-medium text-muted-foreground">Not enough data yet</p>
          )}
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {hasRealizedRuns
              ? `${formatHours(roiSummary?.total_hours_saved ?? 0)} realized from ${totalRuns} runs (${roiSummary?.runs_per_week ?? 0}/wk)`
              : deployedCount > 0
                ? `No executed runs yet (${formatHours(projectedWeeklyHours)}/wk est.)`
                : savingsHaveData
                  ? "Estimated at 80% efficiency"
                  : "Rank candidates or deploy an automation to start measuring"}
          </p>
        </div>

        <div className="py-4 sm:px-6">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Annualized value</p>
            {annualMarker !== "no-data" && <MetricMarker kind={annualMarker} />}
          </div>
          {savingsHaveData ? (
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              {formatCurrency(annualizedSavings)}
            </p>
          ) : (
            <p className="mt-1 text-sm font-medium text-muted-foreground">Not enough data yet</p>
          )}
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {hasRealizedRuns
              ? `${formatCurrency(roiSummary?.total_realized_value_saved ?? 0)} realized from runs`
              : deployedCount > 0
                ? "Waiting for executed automation runs"
                : `At $${hourlyRate}/hr labor rate`}
          </p>
        </div>

        <div className="py-4 pr-4 sm:px-6">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Tasks automated</p>
            {tasksMarker !== "no-data" && <MetricMarker kind={tasksMarker} />}
          </div>
          {hasRealizedRuns ? (
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              {totalRuns}
            </p>
          ) : (
            <p className="mt-1 text-sm font-medium text-muted-foreground">Not enough data yet</p>
          )}
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {hasRealizedRuns
              ? `${Math.round((roiSummary?.success_rate ?? 0) * 100)}% success rate across ${deployedCount} deployed`
              : deployedCount > 0
                ? `${deployedCount} deployed, no executed runs recorded`
                : `${opportunities.length} ranked ${opportunities.length === 1 ? "candidate" : "candidates"} waiting to deploy`}
          </p>
        </div>

        <div className="py-4 sm:pl-6">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">ROI multiple</p>
            {roiMarker !== "no-data" && <MetricMarker kind={roiMarker} />}
          </div>
          {roiMarker === "no-data" ? (
            <p className="mt-1 text-sm font-medium text-muted-foreground">Not enough data yet</p>
          ) : (
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              {roiMultiple.toFixed(1)}x
            </p>
          )}
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {hasRealizedRuns
              ? hasEnoughAfterData
                ? `Against ${formatCurrency(buildCost)} build cost (${roiSummary?.avg_reduction_pct ?? 0}% reduction)`
                : `From runs only; before/after: Not enough data yet`
              : deployedCount > 0
                ? `Against ${formatCurrency(buildCost)} build cost`
                : roiMarker === "no-data"
                  ? "Run analysis to estimate a return"
                  : `Projected against ${roiSummary?.config.build_hours ?? 8}h build per workflow`}
          </p>
        </div>
      </section>
    </div>
  );
}
