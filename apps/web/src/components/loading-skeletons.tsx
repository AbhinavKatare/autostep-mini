import { Skeleton } from "@/components/ui/skeleton";

export function KpiGridSkeleton(): JSX.Element {
  return (
    <div className="grid grid-cols-2 divide-y border-y border-border sm:grid-cols-4 sm:divide-x sm:divide-y-0">
      {Array.from({ length: 4 }).map((_, idx) => (
        <div key={idx} className="space-y-2 py-4 sm:px-5 first:sm:pl-0 last:sm:pr-0">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-7 w-20" />
          <Skeleton className="h-3 w-32" />
        </div>
      ))}
    </div>
  );
}

export function PanelListSkeleton({ rows = 5 }: { readonly rows?: number }): JSX.Element {
  return (
    <div className="space-y-3 border-t border-border pt-5">
      <Skeleton className="h-4 w-44" />
      <div className="divide-y divide-border border-y border-border">
        {Array.from({ length: rows }).map((_, idx) => (
          <div key={idx} className="flex items-center justify-between py-3">
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-64" />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function OverviewDashboardSkeleton(): JSX.Element {
  return (
    <div className="space-y-8">
      <KpiGridSkeleton />
      <Skeleton className="h-64 w-full" />
      <PanelListSkeleton rows={4} />
    </div>
  );
}
