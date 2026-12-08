"use client";

import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { MetricMarker } from "@/components/metric-provenance";
import { Button } from "@/components/ui/button";
import type { ClusterRoiReport } from "@/lib/api/schemas";
import { formatHours } from "@/lib/utils";

export interface BeforeAfterBarChartProps {
  readonly clusters: readonly ClusterRoiReport[];
  readonly onSimulateAfterData?: () => void;
  readonly simulating?: boolean;
  readonly containsSampleData?: boolean;
}

interface BarDatum {
  readonly name: string;
  readonly fullName: string;
  readonly before: number;
  readonly after: number;
  readonly savedPerWeek: number;
  readonly reductionPct: number;
  readonly hasAfter: boolean;
}

function truncateLabel(label: string, maxLen = 34): string {
  return label.length > maxLen ? `${label.slice(0, maxLen - 1)}…` : label;
}

function BeforeAfterTooltip({
  active,
  payload
}: {
  readonly active?: boolean;
  readonly payload?: readonly { readonly payload?: BarDatum }[];
}): JSX.Element | null {
  const datum = payload?.[0]?.payload;
  if (!active || datum === undefined) {
    return null;
  }

  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-md">
      <p className="font-medium text-foreground">{datum.fullName}</p>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Before deployment</span>
          <span className="font-medium text-foreground">{formatHours(datum.before)}/wk</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">After deployment</span>
          <span className="font-medium text-foreground">
            {datum.hasAfter ? `${formatHours(datum.after)}/wk` : "Not enough data yet"}
          </span>
        </div>
        {datum.hasAfter && (
          <div className="flex items-center justify-between gap-5 border-t border-border pt-1">
            <span className="text-muted-foreground">Hours saved</span>
            <span className="font-semibold text-saved">
              {formatHours(datum.savedPerWeek)}/wk ({datum.reductionPct}%)
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export function BeforeAfterBarChart({
  clusters,
  onSimulateAfterData,
  simulating = false,
  containsSampleData = false
}: BeforeAfterBarChartProps): JSX.Element {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setReducedMotion(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);

  const data: BarDatum[] = clusters.map((item) => {
    const before = item.metrics.before_weekly_hours;
    const after = item.metrics.after_weekly_hours;
    const hasAfter = item.metrics.has_enough_after_data;
    return {
      name: truncateLabel(item.cluster.label),
      fullName: item.cluster.label,
      before,
      after: hasAfter ? after : 0,
      savedPerWeek: hasAfter ? Math.max(0, Math.round((before - after) * 10) / 10) : 0,
      reductionPct: item.metrics.reduction_pct,
      hasAfter
    };
  });

  const anyAfterData = clusters.some((c) => c.metrics.has_enough_after_data);
  const chartHeight = Math.max(132, data.length * 68 + 28);

  return (
    <section
      role="region"
      aria-label="Before and after weekly hours by workflow"
      className="space-y-3"
    >
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">Before and after weekly hours</h2>
          {containsSampleData && <MetricMarker kind="sample" />}
        </div>
        <p className="text-xs text-muted-foreground">
          Weekly manual workload before deployment compared with post-deployment weeks
        </p>
      </div>

      {data.length === 0 ? (
        <div className="border-y border-border py-8 text-sm text-muted-foreground">
          No deployed automations yet. Deploy a candidate in Opportunities to compare before and
          after weekly hours.
        </div>
      ) : (
        <>
          {!anyAfterData && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-warning/35 bg-warning/10 px-3.5 py-2.5 text-xs">
              <span className="text-warning">
                Not enough data yet for manual before/after comparison. Showing baseline workload;
                realized savings come from executed automation runs only.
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

          <div className="w-full pt-1" style={{ height: chartHeight }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={data}
                layout="vertical"
                margin={{ top: 4, right: 92, left: 4, bottom: 4 }}
                barGap={4}
              >
                <CartesianGrid stroke="var(--chart-grid)" strokeWidth={1} horizontal={false} />
                <XAxis
                  type="number"
                  tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                  tickLine={false}
                  axisLine={{ stroke: "var(--chart-grid)" }}
                  unit="h"
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={215}
                  tick={{ fontSize: 12, fill: "hsl(var(--foreground))" }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip content={<BeforeAfterTooltip />} cursor={{ fill: "hsl(var(--accent))" }} />
                <Bar
                  dataKey="before"
                  name="Before"
                  fill="var(--chart-before)"
                  radius={[0, 2, 2, 0]}
                  barSize={14}
                  isAnimationActive={!reducedMotion}
                  animationDuration={380}
                >
                  <LabelList
                    dataKey="before"
                    position="right"
                    formatter={(val: unknown) =>
                      typeof val === "number" ? `${val.toFixed(1)}h before` : ""
                    }
                    style={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                  />
                </Bar>
                {anyAfterData && (
                  <Bar
                    dataKey="after"
                    name="After"
                    fill="var(--chart-after)"
                    radius={[0, 2, 2, 0]}
                    barSize={14}
                    isAnimationActive={!reducedMotion}
                    animationDuration={380}
                  >
                    <LabelList
                      dataKey="after"
                      position="right"
                      formatter={(val: unknown) =>
                        typeof val === "number" ? `${val.toFixed(1)}h after` : ""
                      }
                      style={{ fontSize: 12, fill: "hsl(var(--foreground))" }}
                    />
                  </Bar>
                )}
              </BarChart>
            </ResponsiveContainer>
          </div>

          {anyAfterData && (
            <div className="divide-y divide-border border-t border-border text-xs">
              {data
                .filter((d) => d.hasAfter)
                .map((d) => (
                  <div
                    key={d.fullName}
                    className="flex items-center justify-between gap-4 py-2 tabular-nums"
                  >
                    <span className="truncate font-medium text-foreground">{d.fullName}</span>
                    <div className="flex shrink-0 items-center gap-4">
                      <span className="text-muted-foreground">
                        {formatHours(d.before)} to {formatHours(d.after)}/wk
                      </span>
                      <span className="font-semibold text-saved">
                        {formatHours(d.savedPerWeek)} saved/wk (-{d.reductionPct}%)
                      </span>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
