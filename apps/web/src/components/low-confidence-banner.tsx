"use client";

import { AlertTriangle } from "lucide-react";

interface LowConfidenceBannerProps {
  readonly count: number;
  readonly threshold?: number;
  readonly customMessage?: string | null;
}

export function LowConfidenceBanner({
  count,
  threshold = 40,
  customMessage
}: LowConfidenceBannerProps): JSX.Element | null {
  if (count <= 0 || count >= threshold) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-start gap-3 rounded-lg border border-warning/45 bg-warning/10 px-4 py-3 text-xs"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <div className="space-y-0.5">
        <p className="font-semibold tabular-nums text-foreground">
          Low-confidence results: {count} {count === 1 ? "activity" : "activities"} in scope (under{" "}
          {threshold})
        </p>
        <p className="text-muted-foreground">
          {customMessage ??
            `Cluster boundaries and ROI rankings stabilize around ${threshold}+ logged items. Open Options beside Run analysis to lower Min cluster size or combine multiple repositories and sources.`}
        </p>
      </div>
    </div>
  );
}
