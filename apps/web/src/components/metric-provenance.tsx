"use client";

import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type MetricMarkerKind = "measured" | "estimated" | "sample" | "no-data" | "low-confidence";

const MARKER_LABELS: Readonly<Record<MetricMarkerKind, string>> = {
  measured: "Measured",
  estimated: "Estimated",
  sample: "Sample data",
  "no-data": "Not enough data yet",
  "low-confidence": "Low confidence"
};

const MARKER_STYLES: Readonly<Record<MetricMarkerKind, string>> = {
  measured: "border-border bg-secondary text-foreground",
  estimated: "border-border bg-transparent text-muted-foreground",
  sample: "border-warning/35 bg-warning/10 text-warning",
  "no-data": "border-warning/35 bg-warning/10 text-warning",
  "low-confidence": "border-warning/35 bg-warning/10 text-warning"
};

interface MetricMarkerProps {
  readonly kind: MetricMarkerKind;
  readonly className?: string;
  readonly title?: string;
}

/** Small plain-language tag that says where a number came from. */
export function MetricMarker({ kind, className, title }: MetricMarkerProps): JSX.Element {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[11px] font-medium leading-none",
        MARKER_STYLES[kind],
        className
      )}
    >
      {MARKER_LABELS[kind]}
    </span>
  );
}

interface CalculationPopoverProps {
  readonly children: ReactNode;
  readonly label?: string;
  readonly align?: "left" | "right";
}

/** Native disclosure used as a small popover for metric methodology notes. */
export function CalculationPopover({
  children,
  label = "How these numbers are calculated",
  align = "right"
}: CalculationPopoverProps): JSX.Element {
  return (
    <details className="group relative inline-block">
      <summary
        className={cn(
          "flex cursor-pointer list-none items-center gap-1 text-[11px] font-medium text-muted-foreground",
          "hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          "[&::-webkit-details-marker]:hidden"
        )}
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
        {label}
      </summary>
      <div
        className={cn(
          "absolute z-20 mt-2 w-72 space-y-2 rounded-lg border border-border bg-popover p-3 text-xs leading-relaxed text-popover-foreground shadow-md",
          align === "right" ? "right-0" : "left-0"
        )}
      >
        {children}
      </div>
    </details>
  );
}
