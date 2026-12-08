import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  readonly value: number;
}

export function Progress({ value, className, ...props }: ProgressProps): JSX.Element {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      className={cn("relative h-1.5 w-full overflow-hidden rounded bg-secondary", className)}
      {...props}
    >
      <div
        className="h-full rounded bg-primary transition-all duration-200 ease-out"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}
