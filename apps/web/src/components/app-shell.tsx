"use client";

import { Menu, Moon, Sun, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { AnalysisRunControl } from "@/components/analysis-run-control";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { useHealthQuery, useSettingsStatusQuery } from "@/lib/query/hooks";
import { cn } from "@/lib/utils";

interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly description: string;
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    href: "/",
    label: "Overview",
    description: "Weekly workload summary and ranked candidates"
  },
  {
    href: "/opportunities",
    label: "Opportunities",
    description: "Ranked repetitive workflows and score breakdown"
  },
  {
    href: "/roi",
    label: "ROI",
    description: "Before and after weekly hours and realized payback"
  },
  {
    href: "/agent",
    label: "Agent",
    description: "Workflow analyst grounded in workspace tools"
  },
  {
    href: "/activity",
    label: "Activity",
    description: "Webhook audit log, synced CRM leads, and work logs"
  },
  {
    href: "/settings",
    label: "Settings",
    description: "Connector, webhook, Slack, and LLM status"
  }
];

function resolveActiveNav(pathname: string): NavItem {
  if (pathname === "/") {
    return NAV_ITEMS[0] as NavItem;
  }
  return (
    NAV_ITEMS.find((item) => item.href !== "/" && pathname.startsWith(item.href)) ??
    (NAV_ITEMS[0] as NavItem)
  );
}

export function AppShell({ children }: { readonly children: ReactNode }): JSX.Element {
  const pathname = usePathname();
  const activeNav = resolveActiveNav(pathname);
  const { theme, toggleTheme } = useTheme();
  const healthQuery = useHealthQuery();
  const settingsQuery = useSettingsStatusQuery();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const recordedMode = settingsQuery.data?.demo.recorded_mode === true;

  const apiOnline = healthQuery.data?.status === "ok";

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between py-5">
      <div>
        <div className="px-5 pb-5">
          <p className="text-base font-semibold tracking-tight text-foreground">Autostep</p>
          <p className="text-xs text-muted-foreground">Workflow analytics</p>
        </div>

        <nav className="space-y-0.5 px-2" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const isActive = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileNavOpen(false)}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "block rounded border-l-2 px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isActive
                    ? "border-primary bg-accent/70 font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="px-5 pt-4 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              healthQuery.isLoading ? "bg-warning" : apiOnline ? "bg-primary" : "bg-destructive"
            )}
          />
          <span>
            {healthQuery.isLoading
              ? "Connecting to API"
              : apiOnline
                ? "API connected"
                : "API offline"}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen w-full overflow-hidden bg-background text-foreground">
      {/* Narrow 192px text-first desktop rail */}
      <aside className="hidden w-48 shrink-0 border-r border-border/70 bg-background md:flex md:flex-col">
        {sidebarContent}
      </aside>

      {/* Tablet / mobile navigation drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div className="fixed inset-0 bg-foreground/25" onClick={() => setMobileNavOpen(false)} />
          <aside className="relative z-50 flex w-56 flex-col border-r bg-card">
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              className="absolute right-3 top-4 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border/80 bg-background px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              className="md:hidden"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <div className="flex min-w-0 items-baseline gap-3">
              <h1 className="truncate text-xl font-semibold tracking-tight">{activeNav.label}</h1>
              <p className="hidden truncate text-xs text-muted-foreground lg:block">
                {activeNav.description}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <AnalysisRunControl />
            <Button
              variant="outline"
              size="icon"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto px-6 py-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1200px]">
            {recordedMode && (
              <div
                role="status"
                className="mb-4 flex flex-wrap items-center gap-2 rounded border border-warning/35 bg-warning/10 px-4 py-2.5 text-xs"
              >
                <span className="font-semibold text-warning">Recorded mode</span>
                <span className="text-muted-foreground">
                  Live GitHub or Groq calls failed, so cached responses are being replayed. GitHub
                  writes and Slack delivery are paused; run numbers stay unchanged.
                </span>
                {settingsQuery.data?.demo.reasons[0] !== undefined && (
                  <span className="text-muted-foreground">
                    Last fallback: {settingsQuery.data.demo.reasons[0].detail}
                  </span>
                )}
              </div>
            )}
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
