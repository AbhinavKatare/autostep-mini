"use client";

import type { ClusterRoiReport, OpportunityItem, PortfolioRoiSummary } from "@/lib/api/schemas";
import { cn } from "@/lib/utils";

export type DateRangePreset = "all" | "12w" | "8w" | "4w";

const RANGE_OPTIONS: readonly { readonly value: DateRangePreset; readonly label: string }[] = [
  { value: "all", label: "All weeks" },
  { value: "12w", label: "12w" },
  { value: "8w", label: "8w" },
  { value: "4w", label: "4w" }
];

const RANGE_WEEK_COUNT: Readonly<Record<Exclude<DateRangePreset, "all">, number>> = {
  "12w": 12,
  "8w": 8,
  "4w": 4
};

export interface DateRangeSelectorProps {
  readonly value: DateRangePreset;
  readonly onChange: (value: DateRangePreset) => void;
  readonly className?: string;
}

export function DateRangeSelector({
  value,
  onChange,
  className
}: DateRangeSelectorProps): JSX.Element {
  return (
    <div
      role="group"
      aria-label="Select time window"
      className={cn(
        "inline-flex items-center rounded border border-border bg-card p-0.5",
        className
      )}
    >
      {RANGE_OPTIONS.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          aria-pressed={value === opt.value}
          className={cn(
            "rounded px-2.5 py-1 text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === opt.value
              ? "bg-secondary font-medium text-foreground"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function toUtcMondayIsoDate(isoTimestamp: string): string {
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) {
    return "1970-01-05";
  }
  const dayOffset = (parsed.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate() - dayOffset)
  );
  return monday.toISOString().slice(0, 10);
}

export interface AggregatedWeeklyPoint {
  readonly week_start: string;
  readonly hours: number;
  readonly task_count: number;
  readonly automated_runs: number;
  readonly before_hours: number | null;
  readonly after_hours: number | null;
}

export function buildWeeklySeriesForReports(
  reports: readonly ClusterRoiReport[],
  opportunities: readonly OpportunityItem[],
  range: DateRangePreset
): {
  readonly series: AggregatedWeeklyPoint[];
  readonly deployedWeekStarts: string[];
  readonly hasAfterData: boolean;
} {
  interface MutableWeek {
    hours: number;
    taskCount: number;
    automatedRuns: number;
    hasBefore: boolean;
    hasAfter: boolean;
    beforeHours: number;
    afterHours: number;
  }

  const byWeek = new Map<string, MutableWeek>();
  const ensureWeek = (weekStart: string): MutableWeek => {
    const existing = byWeek.get(weekStart);
    if (existing !== undefined) return existing;
    const created: MutableWeek = {
      hours: 0,
      taskCount: 0,
      automatedRuns: 0,
      hasBefore: false,
      hasAfter: false,
      beforeHours: 0,
      afterHours: 0
    };
    byWeek.set(weekStart, created);
    return created;
  };

  let hasAfterData = false;
  const deployedWeekSet = new Set<string>();

  if (reports.length > 0) {
    for (const report of reports) {
      if (report.deployed_at !== null) {
        const depWeek = toUtcMondayIsoDate(report.deployed_at);
        deployedWeekSet.add(depWeek);
        ensureWeek(depWeek);
      }
      for (const point of report.time_series) {
        const bucket = ensureWeek(point.week_start);
        bucket.hours += point.hours;
        bucket.taskCount += point.task_count;
        bucket.automatedRuns += point.automated_runs;
        if (point.period === "after") {
          hasAfterData = true;
          bucket.hasAfter = true;
          bucket.afterHours += point.hours;
        } else {
          bucket.hasBefore = true;
          bucket.beforeHours += point.hours;
        }
      }
    }
  } else {
    // Before any automation is deployed, show baseline weekly frequency hours from opportunities
    for (const opp of opportunities) {
      for (const pt of opp.weekly_frequency) {
        const bucket = ensureWeek(pt.week_start);
        const estHours = (pt.count * opp.avg_minutes) / 60;
        bucket.hours += estHours;
        bucket.taskCount += pt.count;
        bucket.hasBefore = true;
        bucket.beforeHours += estHours;
      }
    }
  }

  let allWeeks = Array.from(byWeek.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([week_start, val]) => ({
      week_start,
      hours: Math.round(val.hours * 100) / 100,
      task_count: val.taskCount,
      automated_runs: val.automatedRuns,
      before_hours: val.hasBefore ? Math.round(val.beforeHours * 100) / 100 : null,
      after_hours: val.hasAfter ? Math.round(val.afterHours * 100) / 100 : null
    }));

  if (range !== "all") {
    const keep = RANGE_WEEK_COUNT[range];
    if (allWeeks.length > keep) {
      allWeeks = allWeeks.slice(allWeeks.length - keep);
    }
  }

  const visibleWeeks = new Set(allWeeks.map((w) => w.week_start));
  const deployedWeekStarts = Array.from(deployedWeekSet)
    .filter((w) => visibleWeeks.has(w))
    .sort();

  return {
    series: allWeeks,
    deployedWeekStarts,
    hasAfterData
  };
}

export interface TeamSavingsDatum {
  readonly team: string;
  readonly weekly_hours_saved: number;
  readonly annualized_savings_usd: number;
  readonly opportunity_count: number;
}

export function buildSavingsByTeam(
  opportunities: readonly OpportunityItem[],
  roiSummary: PortfolioRoiSummary | undefined
): TeamSavingsDatum[] {
  const hourlyRate = roiSummary?.config.hourly_rate ?? 75;
  const roiByCluster = new Map<number, ClusterRoiReport>();
  for (const rep of roiSummary?.clusters ?? []) {
    roiByCluster.set(rep.cluster.id, rep);
  }

  const byTeam = new Map<string, { weeklyHours: number; count: number }>();

  for (const opp of opportunities) {
    const teams = opp.teams.length > 0 ? opp.teams : ["General"];
    const roiReport = roiByCluster.get(opp.cluster_id);
    const weeklyHours =
      roiReport !== undefined && roiReport.metrics.after_weeks > 0
        ? roiReport.metrics.weekly_hours_saved
        : opp.estimated_weekly_savings_hours;

    const share = weeklyHours / teams.length;
    for (const team of teams) {
      const current = byTeam.get(team) ?? { weeklyHours: 0, count: 0 };
      current.weeklyHours += share;
      current.count += 1;
      byTeam.set(team, current);
    }
  }

  return Array.from(byTeam.entries())
    .map(([team, val]) => {
      const roundedWeekly = Math.round(val.weeklyHours * 100) / 100;
      return {
        team,
        weekly_hours_saved: roundedWeekly,
        annualized_savings_usd: Math.round(roundedWeekly * 52 * hourlyRate),
        opportunity_count: val.count
      };
    })
    .sort((a, b) => b.weekly_hours_saved - a.weekly_hours_saved);
}
