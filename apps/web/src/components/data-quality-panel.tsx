"use client";

import { MetricMarker } from "@/components/metric-provenance";
import type { DataQualitySummary } from "@/lib/api/schemas";

interface DataQualityPanelProps {
  readonly dataQuality: DataQualitySummary;
}

function formatDateShort(iso: string | null): string {
  if (iso === null) {
    return "No dates";
  }
  return iso.slice(0, 10);
}

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(0)}%`;
}

export function DataQualityPanel({ dataQuality }: DataQualityPanelProps): JSX.Element {
  const { date_range, estimated_minutes, clustering, by_source, by_team, by_github_kind } =
    dataQuality;

  const hasGitHub =
    by_github_kind.issue +
      by_github_kind.pr +
      by_github_kind.review_comment +
      by_github_kind.commit >
    0;

  const sampleSummary = [
    dataQuality.sample_data.sample_activities > 0
      ? `${dataQuality.sample_data.sample_activities} bundled`
      : null,
    dataQuality.sample_data.illustrative_activities > 0
      ? `${dataQuality.sample_data.illustrative_activities} illustrative`
      : null
  ]
    .filter((part): part is string => part !== null)
    .join(", ");

  return (
    <section className="space-y-3 border-t border-border pt-6" aria-label="Data quality summary">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-foreground">Data quality &amp; coverage</h2>
          <p className="text-xs text-muted-foreground">
            Computed directly from stored activity logs
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums text-muted-foreground">
          {dataQuality.sample_data.present && (
            <span className="flex items-center gap-1.5">
              <MetricMarker
                kind="sample"
                title="Demo rows loaded from the bundled sample file or developer simulator."
              />
              {sampleSummary}
            </span>
          )}
          <span>
            {by_source.length} {by_source.length === 1 ? "source" : "sources"}, {by_team.length}{" "}
            {by_team.length === 1 ? "repo/team" : "repos/teams"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 divide-y divide-border border-y border-border md:grid-cols-4 md:divide-x md:divide-y-0">
        <div className="px-0 py-3 md:pr-4">
          <p className="text-xs text-muted-foreground">Item count</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
            {dataQuality.total_activities}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {clustering.clustered_count} clustered, {clustering.unclustered_count} unclustered
          </p>
        </div>

        <div className="px-0 py-3 md:px-4">
          <p className="text-xs text-muted-foreground">Date range</p>
          <p className="mt-1 text-sm font-semibold tabular-nums text-foreground">
            {date_range.earliest !== null && date_range.latest !== null
              ? `${formatDateShort(date_range.earliest)} to ${formatDateShort(date_range.latest)}`
              : "No timestamps"}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {date_range.span_days.toFixed(1)} days ({date_range.observation_weeks} wk window)
          </p>
        </div>

        <div className="px-0 py-3 md:px-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">Estimated minutes share</p>
            <MetricMarker kind="estimated" />
          </div>
          <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
            {formatPercent(estimated_minutes.estimated_minutes_share)}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {estimated_minutes.estimated_count} of {dataQuality.total_activities} items (
            {formatPercent(estimated_minutes.estimated_activity_share)})
          </p>
        </div>

        <div className="px-0 py-3 md:pl-4">
          <p className="text-xs text-muted-foreground">Items per cluster</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-foreground">
            {clustering.avg_items_per_cluster !== null
              ? clustering.avg_items_per_cluster.toFixed(1)
              : "None"}
          </p>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {clustering.cluster_count > 0
              ? `${clustering.cluster_count} clusters (min ${clustering.min_items_per_cluster}, max ${clustering.max_items_per_cluster})`
              : "Run analysis to form clusters"}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs tabular-nums text-muted-foreground">
        <span>
          <strong className="font-medium text-foreground">Sources:</strong>{" "}
          {by_source.length > 0
            ? by_source.map((s) => `${s.tool_source} (${s.count})`).join(", ")
            : "None"}
        </span>
        {hasGitHub && (
          <span>
            <strong className="font-medium text-foreground">GitHub items:</strong>{" "}
            {by_github_kind.issue} issues, {by_github_kind.pr} PRs, {by_github_kind.commit} commits,{" "}
            {by_github_kind.review_comment} review comments
          </span>
        )}
      </div>
    </section>
  );
}
