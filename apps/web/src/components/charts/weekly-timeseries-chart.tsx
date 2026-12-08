"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import type { AggregatedWeeklyPoint } from "@/components/date-range-selector";
import { MetricMarker } from "@/components/metric-provenance";
import { Button } from "@/components/ui/button";
import { formatHours } from "@/lib/utils";

export interface WeeklyTimeseriesChartProps {
  readonly data: readonly AggregatedWeeklyPoint[];
  readonly deployedWeekStarts: readonly string[];
  readonly hasAfterData: boolean;
  readonly hasDeployments: boolean;
  readonly onSimulateAfterData?: () => void;
  readonly simulating?: boolean;
  readonly containsSampleData?: boolean;
}

interface PlottedWeekPoint extends AggregatedWeeklyPoint {
  readonly plot_before: number | null;
  readonly plot_after: number | null;
}

function WeeklyTooltip({
  active,
  payload
}: {
  readonly active?: boolean;
  readonly payload?: readonly { readonly payload?: PlottedWeekPoint }[];
}): JSX.Element | null {
  const point = payload?.[0]?.payload;
  if (!active || point === undefined) {
    return null;
  }

  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-md">
      <p className="font-medium text-foreground">Week of {point.week_start}</p>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Manual hours</span>
          <span className="font-medium text-foreground">{formatHours(point.hours)}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Manual tasks</span>
          <span>{point.task_count}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Automated runs</span>
          <span className="font-medium text-foreground">{point.automated_runs}</span>
        </div>
      </div>
    </div>
  );
}

export function WeeklyTimeseriesChart({
  data,
  deployedWeekStarts,
  hasAfterData,
  hasDeployments,
  onSimulateAfterData,
  simulating = false,
  containsSampleData = false
}: WeeklyTimeseriesChartProps): JSX.Element {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setReducedMotion(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);

  const plottedData: PlottedWeekPoint[] = useMemo(() => {
    const firstAfterIdx = data.findIndex((pt) => pt.after_hours !== null);
    return data.map((pt, idx) => {
      if (!hasAfterData || firstAfterIdx === -1) {
        return {
          ...pt,
          plot_before: pt.hours,
          plot_after: null
        };
      }
      // Bridge the last before-week to the first after-week so the line steps down continuously
      const isBridgeWeek = idx === firstAfterIdx - 1;
      return {
        ...pt,
        plot_before: idx < firstAfterIdx ? pt.hours : null,
        plot_after: idx >= firstAfterIdx || isBridgeWeek ? pt.hours : null
      };
    });
  }, [data, hasAfterData]);

  return (
    <section
      role="region"
      aria-label="Weekly manual hours and automation deployment timeline"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">Weekly manual hours</h2>
            {containsSampleData && <MetricMarker kind="sample" />}
          </div>
          <p className="text-xs text-muted-foreground">
            Weekly manual task hours across observed weeks
          </p>
        </div>

        {data.length > 0 && (
          <div className="flex items-center gap-4 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-3" style={{ backgroundColor: "var(--chart-before)" }} />
              Before deployment
            </span>
            {hasAfterData && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3" style={{ backgroundColor: "var(--chart-after)" }} />
                After deployment
              </span>
            )}
          </div>
        )}
      </div>

      {data.length === 0 ? (
        <div className="border-y border-border py-8 text-sm text-muted-foreground">
          No weekly history yet. Run analysis on loaded activities to plot weekly manual hours.
        </div>
      ) : (
        <>
          {hasDeployments && !hasAfterData && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-warning/35 bg-warning/10 px-3.5 py-2.5 text-xs">
              <span className="text-warning">
                Not enough data yet for post-deployment weekly comparison. Showing baseline hours
                and any realized savings from executed runs.
              </span>
              {onSimulateAfterData !== undefined && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onSimulateAfterData}
                  disabled={simulating}
                >
                  {simulating ? "Simulating..." : "Simulate illustrative after-data (dev)"}
                </Button>
              )}
            </div>
          )}

          <div className="h-[205px] w-full pt-1">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={plottedData} margin={{ top: 18, right: 16, left: -12, bottom: 4 }}>
                <CartesianGrid stroke="var(--chart-grid)" strokeWidth={1} vertical={false} />
                <XAxis
                  dataKey="week_start"
                  minTickGap={28}
                  tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                  tickLine={false}
                  axisLine={{ stroke: "var(--chart-grid)" }}
                />
                <YAxis
                  tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                  tickLine={false}
                  axisLine={false}
                  unit="h"
                />
                <Tooltip content={<WeeklyTooltip />} />
                {deployedWeekStarts.map((week) => (
                  <ReferenceLine
                    key={week}
                    x={week}
                    stroke="hsl(var(--primary))"
                    strokeWidth={1.5}
                    strokeDasharray="3 3"
                    label={{
                      value: "Automation deployed",
                      position: "top",
                      fill: "hsl(var(--primary))",
                      fontSize: 12,
                      fontWeight: 500
                    }}
                  />
                ))}
                <Line
                  type="linear"
                  dataKey="plot_before"
                  name="Before deployment"
                  stroke="var(--chart-before)"
                  strokeWidth={1.5}
                  dot={{ r: 2, fill: "var(--chart-before)" }}
                  activeDot={{ r: 4 }}
                  connectNulls={false}
                  isAnimationActive={!reducedMotion}
                  animationDuration={380}
                />
                {hasAfterData && (
                  <Line
                    type="linear"
                    dataKey="plot_after"
                    name="After deployment"
                    stroke="var(--chart-after)"
                    strokeWidth={1.75}
                    dot={{ r: 2.5, fill: "var(--chart-after)" }}
                    activeDot={{ r: 4 }}
                    connectNulls={false}
                    isAnimationActive={!reducedMotion}
                    animationDuration={380}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </section>
  );
}
