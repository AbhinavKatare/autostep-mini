"use client";

import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export interface AgentToolStep {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly status: "running" | "completed" | "error";
  readonly summary?: string;
}

export interface AgentToolStepCardProps {
  readonly step: AgentToolStep;
  readonly defaultExpanded?: boolean;
}

function formatCompactArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) {
    return "no arguments";
  }
  return entries
    .map(
      ([key, value]) =>
        `${key}: ${typeof value === "string" ? `"${value}"` : JSON.stringify(value)}`
    )
    .join(", ");
}

export function AgentToolStepCard({
  step,
  defaultExpanded = false
}: AgentToolStepCardProps): JSX.Element {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const isRunning = step.status === "running";
  const isError = step.status === "error";

  return (
    <div
      className={cn(
        "rounded border border-border bg-card text-xs",
        isError && "border-destructive/40"
      )}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {expanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}

          <code className="shrink-0 font-mono text-xs font-medium text-foreground">
            {step.name}
          </code>

          <span className="truncate text-xs text-muted-foreground">
            {isRunning
              ? formatCompactArgs(step.args)
              : step.summary !== undefined
                ? step.summary
                : formatCompactArgs(step.args)}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {isRunning && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
          <Badge variant={isRunning ? "default" : isError ? "destructive" : "outline"}>
            {isRunning ? "Running" : isError ? "Error" : "Done"}
          </Badge>
        </div>
      </button>

      {expanded && (
        <div className="space-y-2.5 border-t border-border px-3 py-2.5">
          <div>
            <p className="text-xs font-medium text-muted-foreground">Arguments</p>
            <pre className="mt-1 overflow-x-auto rounded bg-secondary p-2 font-mono text-xs text-foreground">
              {JSON.stringify(step.args, null, 2)}
            </pre>
          </div>

          {step.summary !== undefined && (
            <div>
              <p className="text-xs font-medium text-muted-foreground">Result summary</p>
              <p className="mt-0.5 text-xs text-foreground">{step.summary}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
