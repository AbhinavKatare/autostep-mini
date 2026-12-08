import { cn } from "@/lib/utils";

export interface EaseDotsProps {
  readonly score: number;
  readonly showLabel?: boolean;
  readonly className?: string;
}

export function EaseDots({ score, showLabel = true, className }: EaseDotsProps): JSX.Element {
  const clamped = Math.max(0, Math.min(5, Math.round(score)));

  return (
    <div
      className={cn("inline-flex items-center gap-2", className)}
      aria-label={`Ease score ${clamped} out of 5`}
      title={`Ease score: ${clamped}/5`}
    >
      <div className="flex items-center gap-1">
        {Array.from({ length: 5 }).map((_, idx) => (
          <span
            key={idx}
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              idx < clamped ? "bg-foreground/75" : "bg-border"
            )}
          />
        ))}
      </div>
      {showLabel && <span className="text-xs tabular-nums text-muted-foreground">{clamped}/5</span>}
    </div>
  );
}
