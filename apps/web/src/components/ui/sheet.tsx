"use client";

import { X } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface SideDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly headerBadges?: ReactNode;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}

export function SideDrawer({
  open,
  onClose,
  title,
  subtitle,
  headerBadges,
  footer,
  children,
  className
}: SideDrawerProps): JSX.Element | null {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-foreground/25 transition-opacity" onClick={onClose} />

      <div
        className={cn(
          "relative z-10 flex h-full w-full max-w-xl flex-col border-l border-border bg-card text-card-foreground shadow-lg",
          className
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-6 py-4">
          <div className="min-w-0 space-y-1">
            {headerBadges !== undefined && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {headerBadges}
              </div>
            )}
            <h2 className="text-xl font-semibold tracking-tight text-foreground">{title}</h2>
            {subtitle !== undefined && <p className="text-xs text-muted-foreground">{subtitle}</p>}
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="Close drawer"
            className="shrink-0"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

        {footer !== undefined && (
          <div className="shrink-0 border-t border-border bg-card px-6 py-4">{footer}</div>
        )}
      </div>
    </div>
  );
}
