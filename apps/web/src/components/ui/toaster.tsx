"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { dismissToast, subscribeToToasts, type ToastItem } from "@/lib/toast-bus";
import { cn } from "@/lib/utils";

export function Toaster(): JSX.Element {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);

  useEffect(() => {
    return subscribeToToasts(setToasts);
  }, []);

  if (toasts.length === 0) {
    return <div className="pointer-events-none fixed bottom-4 right-4 z-50" aria-live="polite" />;
  }

  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2"
      aria-live="polite"
    >
      {toasts.map((item) => (
        <div
          key={item.id}
          role={item.variant === "error" ? "alert" : "status"}
          className={cn(
            "pointer-events-auto flex items-start justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-card-foreground shadow-md animate-toast-in",
            item.variant === "error" && "border-destructive/50"
          )}
        >
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                "text-sm font-medium",
                item.variant === "error" ? "text-destructive" : "text-foreground"
              )}
            >
              {item.title}
            </p>
            {item.description !== undefined && (
              <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(item.id)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
