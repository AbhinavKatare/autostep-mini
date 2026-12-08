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
import type { TeamSavingsDatum } from "@/components/date-range-selector";
import { formatCurrency, formatHours } from "@/lib/utils";

export interface SavingsByTeamChartProps {
  readonly data: readonly TeamSavingsDatum[];
  readonly subtitle?: string;
}

function TeamSavingsTooltip({
  active,
  payload
}: {
  readonly active?: boolean;
  readonly payload?: readonly { readonly payload?: TeamSavingsDatum }[];
}): JSX.Element | null {
  const datum = payload?.[0]?.payload;
  if (!active || datum === undefined) {
    return null;
  }

  return (
    <div className="rounded-lg border border-border bg-popover px-3 py-2.5 text-xs text-popover-foreground shadow-md">
      <p className="font-medium text-foreground">{datum.team}</p>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Hours saved / week</span>
          <span className="font-semibold text-saved">{formatHours(datum.weekly_hours_saved)}</span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Annualized value</span>
          <span className="font-medium text-foreground">
            {formatCurrency(datum.annualized_savings_usd)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-5">
          <span className="text-muted-foreground">Workflows</span>
          <span>{datum.opportunity_count}</span>
        </div>
      </div>
    </div>
  );
}

export function SavingsByTeamChart({
  data,
  subtitle = "Weekly hours saved or recoverable by department"
}: SavingsByTeamChartProps): JSX.Element {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setReducedMotion(window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }, []);

  return (
    <section role="region" aria-label="Hours saved by team" className="space-y-3">
      <div>
        <h2 className="text-base font-semibold text-foreground">Hours saved by team</h2>
        <p className="text-xs text-muted-foreground">{subtitle}</p>
      </div>

      {data.length === 0 ? (
        <div className="border-y border-border py-8 text-sm text-muted-foreground">
          No team breakdown yet. Run analysis to attribute weekly hours saved by department.
        </div>
      ) : (
        <div className="h-[220px] w-full pt-1">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={[...data]}
              layout="vertical"
              margin={{ top: 4, right: 44, left: 4, bottom: 4 }}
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
                dataKey="team"
                width={90}
                tick={{ fontSize: 12, fill: "hsl(var(--foreground))" }}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip content={<TeamSavingsTooltip />} cursor={{ fill: "hsl(var(--accent))" }} />
              <Bar
                dataKey="weekly_hours_saved"
                name="Hours saved / week"
                fill="var(--chart-saved)"
                radius={[0, 2, 2, 0]}
                barSize={14}
                isAnimationActive={!reducedMotion}
                animationDuration={380}
              >
                <LabelList
                  dataKey="weekly_hours_saved"
                  position="right"
                  formatter={(val: unknown) =>
                    typeof val === "number" ? `${val.toFixed(1)}h` : ""
                  }
                  style={{ fontSize: 12, fill: "hsl(var(--saved))" }}
                />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
