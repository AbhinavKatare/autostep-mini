"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLoadSampleDataMutation } from "@/lib/query/hooks";

export interface EmptyStateCardProps {
  readonly title: string;
  readonly description: string;
  readonly actionLabel?: string;
  readonly onSampleLoaded?: () => void;
  readonly secondaryAction?: {
    readonly label: string;
    readonly onClick: () => void;
    readonly loading?: boolean;
  };
}

export function EmptyStateCard({
  title,
  description,
  actionLabel = "Load sample data",
  onSampleLoaded,
  secondaryAction
}: EmptyStateCardProps): JSX.Element {
  const loadSample = useLoadSampleDataMutation();

  const handleLoadSample = (): void => {
    loadSample.mutate(undefined, {
      onSuccess() {
        onSampleLoaded?.();
      }
    });
  };

  return (
    <div className="border-y border-border py-10">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-1 max-w-xl text-sm text-muted-foreground">{description}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <Button onClick={handleLoadSample} disabled={loadSample.isPending}>
          {loadSample.isPending ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading sample data...
            </>
          ) : (
            actionLabel
          )}
        </Button>
        {secondaryAction !== undefined && (
          <Button
            variant="outline"
            onClick={secondaryAction.onClick}
            disabled={secondaryAction.loading}
          >
            {secondaryAction.label}
          </Button>
        )}
      </div>
    </div>
  );
}
