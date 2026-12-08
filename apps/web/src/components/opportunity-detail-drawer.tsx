"use client";

import { useState } from "react";
import { EaseDots } from "@/components/ease-dots";
import { FrequencySparkline } from "@/components/frequency-sparkline";
import { MetricMarker } from "@/components/metric-provenance";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { SideDrawer } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import type { OpportunityItem } from "@/lib/api/schemas";
import { useDeployAutomationMutation, useOpportunityDetailQuery } from "@/lib/query/hooks";
import { formatCurrency, formatHours } from "@/lib/utils";

export interface OpportunityDetailDrawerProps {
  readonly opportunity: OpportunityItem | null;
  readonly onClose: () => void;
}

const DEFAULT_HOURLY_RATE = 75;

export function OpportunityDetailDrawer({
  opportunity,
  onClose
}: OpportunityDetailDrawerProps): JSX.Element {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const deployMutation = useDeployAutomationMutation();

  const detailQuery = useOpportunityDetailQuery(opportunity?.id ?? null);
  const active = detailQuery.data ?? opportunity;

  const isAutomated = active?.cluster.status === "automated";
  const baselineMinutes =
    active !== null ? Math.round((active.avg_minutes > 0 ? active.avg_minutes : 15) * 10) / 10 : 15;

  const handleConfirmDeploy = (): void => {
    if (active === null) return;
    deployMutation.mutate(
      {
        cluster_id: active.cluster_id,
        minutes_saved_per_run: baselineMinutes
      },
      {
        onSuccess() {
          setConfirmOpen(false);
        }
      }
    );
  };

  const b = active?.score_breakdown;
  const risks = active?.risks ?? [];
  const sampleTasks = detailQuery.data?.sample_activities ?? [];

  return (
    <>
      <SideDrawer
        open={opportunity !== null}
        onClose={onClose}
        title={active?.cluster.label ?? ""}
        subtitle={
          active !== null
            ? `${active.cluster.task_count} tasks observed across ${active.score_breakdown.observation_weeks} weeks`
            : undefined
        }
        headerBadges={
          active !== null ? (
            <>
              <span className="font-medium tabular-nums text-foreground">Rank #{active.rank}</span>
              <Badge variant={isAutomated ? "default" : "secondary"}>
                {isAutomated ? "Automated" : "Candidate"}
              </Badge>
              {active.cluster.task_count < 40 && (
                <MetricMarker
                  kind="low-confidence"
                  title="Fewer than 40 observed tasks; rankings may be noisy."
                />
              )}
              {active.teams.length > 0 && <span>{active.teams.join(", ")}</span>}
            </>
          ) : undefined
        }
        footer={
          active !== null ? (
            <div className="flex items-center justify-between gap-4">
              <div className="text-xs tabular-nums text-muted-foreground">
                <span className="font-semibold text-saved">
                  {formatHours(active.estimated_weekly_savings_hours)} saved/wk
                </span>{" "}
                ({formatCurrency(active.estimated_weekly_savings_hours * 52 * DEFAULT_HOURLY_RATE)}
                /yr at ${DEFAULT_HOURLY_RATE}/hr)
              </div>
              {isAutomated ? (
                <Button variant="secondary" disabled>
                  Automation deployed
                </Button>
              ) : (
                <Button onClick={() => setConfirmOpen(true)} disabled={deployMutation.isPending}>
                  Deploy automation
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {active !== null && (
          <div className="space-y-6">
            {/* Summary + flat hairline metrics */}
            <section className="space-y-4">
              <p className="text-sm text-foreground">{active.cluster.summary}</p>
              {active.cluster.task_count < 40 && (
                <p className="text-xs text-muted-foreground">
                  Low confidence: based on {active.cluster.task_count} observed tasks (under 40).
                </p>
              )}

              <div className="grid grid-cols-2 divide-y border-y border-border sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                <div className="py-3 pr-3">
                  <p className="text-xs text-muted-foreground">Wasted / week</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                    {formatHours(active.cluster.weekly_hours)}
                  </p>
                </div>
                <div className="py-3 sm:px-3">
                  <p className="text-xs text-muted-foreground">Est. saved / week</p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums text-saved">
                    {formatHours(active.estimated_weekly_savings_hours)}
                  </p>
                </div>
                <div className="py-3 pr-3 sm:px-3">
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    Avg duration
                    <MetricMarker
                      kind="estimated"
                      title="GitHub item durations are derived from open-to-close time."
                    />
                  </p>
                  <p className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                    {active.avg_minutes.toFixed(0)} min
                  </p>
                </div>
                <div className="py-3 sm:pl-3">
                  <p className="text-xs text-muted-foreground">Ease</p>
                  <div className="mt-1">
                    <EaseDots score={active.cluster.ease_score} />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-muted-foreground">Tools:</span>
                  {active.tools_involved.length > 0 ? (
                    active.tools_involved.map((tool) => (
                      <Badge key={tool} variant="outline">
                        {tool}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">Weekly trend</span>
                  <FrequencySparkline points={active.weekly_frequency} width={96} height={22} />
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-muted-foreground">
                GitHub item durations are estimated from open-to-close time; other durations come
                from logged work.
              </p>
            </section>

            {/* Three-part plain-number score breakdown */}
            {b !== undefined && (
              <section className="space-y-2 border-t border-border pt-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-base font-semibold text-foreground">
                    Why it ranked #{active.rank}
                  </h3>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    Score {active.score.toFixed(3)}
                  </span>
                </div>

                <table className="w-full border-collapse text-xs">
                  <tbody className="divide-y divide-border border-y border-border">
                    <tr>
                      <td className="py-2 text-muted-foreground">Frequency</td>
                      <td className="py-2 text-right tabular-nums text-foreground">
                        {b.frequency_per_week.toFixed(1)} runs/wk
                      </td>
                      <td className="w-28 py-2 text-right tabular-nums text-muted-foreground">
                        {b.normalized_frequency.toFixed(2)} of 1.00
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 text-muted-foreground">Average duration</td>
                      <td className="py-2 text-right tabular-nums text-foreground">
                        {b.avg_minutes.toFixed(1)} min/run
                      </td>
                      <td className="w-28 py-2 text-right tabular-nums text-muted-foreground">
                        {b.normalized_avg_minutes.toFixed(2)} of 1.00
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 text-muted-foreground">Implementation ease</td>
                      <td className="py-2 text-right tabular-nums text-foreground">
                        {b.ease_score} out of 5
                      </td>
                      <td className="w-28 py-2 text-right tabular-nums text-muted-foreground">
                        {b.ease_weight.toFixed(2)} weight
                      </td>
                    </tr>
                  </tbody>
                </table>
              </section>
            )}

            {/* Suggested automation */}
            <section className="space-y-1.5 border-t border-border pt-5">
              <h3 className="text-base font-semibold text-foreground">Suggested automation</h3>
              <p className="text-sm text-foreground">
                {active.suggested_automation ?? active.cluster.rationale}
              </p>
              {active.ease_rationale !== undefined &&
                active.ease_rationale !== active.suggested_automation &&
                !active.ease_rationale.startsWith("Fallback heuristic") && (
                  <p className="text-xs text-muted-foreground">{active.ease_rationale}</p>
                )}
            </section>

            {/* Risks */}
            <section className="space-y-2 border-t border-border pt-5">
              <h3 className="text-base font-semibold text-foreground">Risks and checks</h3>
              {risks.length > 0 ? (
                <ul className="space-y-1.5 text-xs">
                  {risks.map((risk, idx) => (
                    <li key={idx} className="border-l-2 border-warning pl-3 py-0.5 text-foreground">
                      {risk}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No implementation risks flagged for this workflow.
                </p>
              )}
            </section>

            {/* Representative tasks */}
            <section className="space-y-2 border-t border-border pt-5">
              <h3 className="text-base font-semibold text-foreground">Representative tasks</h3>
              {detailQuery.isLoading ? (
                <div className="space-y-2">
                  {Array.from({ length: 3 }).map((_, idx) => (
                    <Skeleton key={idx} className="h-12 w-full" />
                  ))}
                </div>
              ) : sampleTasks.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No representative tasks attached to this workflow.
                </p>
              ) : (
                <div className="divide-y divide-border border-y border-border">
                  {sampleTasks.map((task) => (
                    <div key={task.id} className="py-2.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="truncate text-xs font-medium text-foreground">{task.title}</p>
                        <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
                          <span>{task.tool_source}</span>
                          <span className="font-medium text-foreground">{task.minutes_spent}m</span>
                          {task.minutes_estimated ? (
                            <MetricMarker
                              kind="estimated"
                              title="Duration derived from open-to-close time."
                            />
                          ) : null}
                          {task.id.startsWith("act_sim_") ||
                          /^act_\d{4}$/.test(task.id) ||
                          task.title.includes("[Illustrative]") ? (
                            <MetricMarker kind="sample" />
                          ) : null}
                        </div>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                        {task.description}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {task.person}, {task.team}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </SideDrawer>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={handleConfirmDeploy}
        loading={deployMutation.isPending}
        title="Deploy automation?"
        description={
          active !== null
            ? `Enable the webhook automation for "${active.cluster.label}" and record deployment time to measure before and after weekly hours.`
            : undefined
        }
        confirmLabel="Deploy automation"
      >
        {active !== null && (
          <div className="divide-y divide-border border-y border-border text-xs">
            <div className="flex justify-between py-2">
              <span className="text-muted-foreground">Baseline saved per run</span>
              <span className="font-medium tabular-nums text-foreground">
                {baselineMinutes} min
              </span>
            </div>
            <div className="flex justify-between py-2">
              <span className="text-muted-foreground">Estimated hours saved</span>
              <span className="font-semibold tabular-nums text-saved">
                {formatHours(active.estimated_weekly_savings_hours)}/wk
              </span>
            </div>
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}
