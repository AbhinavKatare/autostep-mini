import { cn } from "@/lib/utils";

export interface WeeklyFrequencyPoint {
  readonly week_start: string;
  readonly count: number;
}

export interface FrequencySparklineProps {
  readonly points: readonly WeeklyFrequencyPoint[];
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
}

export function FrequencySparkline({
  points,
  width = 80,
  height = 20,
  className
}: FrequencySparklineProps): JSX.Element {
  if (points.length === 0) {
    return (
      <span className={cn("text-xs text-muted-foreground", className)} style={{ width }}>
        No data
      </span>
    );
  }

  const paddingX = 2;
  const paddingY = 3;
  const innerW = Math.max(1, width - paddingX * 2);
  const innerH = Math.max(1, height - paddingY * 2);
  const counts = points.map((p) => p.count);
  const maxCount = Math.max(1, ...counts);
  const minCount = Math.min(0, ...counts);
  const span = Math.max(1, maxCount - minCount);

  const coords = points.map((point, idx) => {
    const x =
      points.length === 1 ? paddingX + innerW / 2 : paddingX + (idx / (points.length - 1)) * innerW;
    const normalized = (point.count - minCount) / span;
    const y = paddingY + innerH - normalized * innerH;
    return { x, y, point };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");

  const last = coords[coords.length - 1];
  const totalRuns = counts.reduce((sum, val) => sum + val, 0);

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn("overflow-visible text-muted-foreground", className)}
      role="img"
      aria-label={`Weekly frequency across ${points.length} weeks (${totalRuns} tasks)`}
    >
      <title>{points.map((p) => `${p.week_start}: ${p.count}`).join(", ")}</title>
      <path
        d={linePath}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {last !== undefined && <circle cx={last.x} cy={last.y} r="1.75" fill="currentColor" />}
    </svg>
  );
}
