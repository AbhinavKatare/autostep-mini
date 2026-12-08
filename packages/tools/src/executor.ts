import {
  estimateSavingsTool,
  EXPLICIT_WRITE_TOOL_NAME,
  findAutomationCandidatesTool,
  getOpportunityDetailsTool,
  getRoiReportTool,
  getTriageRunsTool,
  isAutostepToolName,
  listRecentWebhookEventsTool,
  listRepoIssuesTool,
  retriageIssueTool,
  searchSimilarTasksTool,
  SHARED_TOOL_BY_NAME,
  summarizeRecentActivityTool,
  type AutostepToolName
} from "./definitions.js";
import type { AutostepToolsBackend, ToolBackendError } from "./schemas.js";

export interface SharedToolExecutionResult {
  readonly isError: boolean;
  readonly summary: string;
  readonly data: Record<string, unknown>;
}

export interface ExecuteSharedToolOptions {
  readonly allowWriteTools?: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function okResult(summary: string, data: Record<string, unknown>): SharedToolExecutionResult {
  return {
    isError: false,
    summary,
    data
  };
}

function errResult(toolName: string, error: ToolBackendError | string): SharedToolExecutionResult {
  const detail = typeof error === "string" ? error : error.message;
  const payload: Record<string, unknown> =
    typeof error === "string"
      ? { error: { tool: toolName, kind: "error", message: error } }
      : {
          error: {
            tool: toolName,
            kind: error.kind,
            ...(error.statusCode !== undefined ? { status_code: error.statusCode } : {}),
            ...(error.apiCode !== undefined ? { code: error.apiCode } : {}),
            message: error.message
          }
        };

  return {
    isError: true,
    summary: `Error in ${toolName}: ${detail}`,
    data: payload
  };
}

function formatZodIssues(
  issues: readonly { readonly path: (string | number)[]; readonly message: string }[]
): string {
  return issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
}

async function runToolHandler(
  toolName: AutostepToolName,
  rawInput: unknown,
  backend: AutostepToolsBackend
): Promise<SharedToolExecutionResult> {
  switch (toolName) {
    case "find_automation_candidates": {
      const parsed = findAutomationCandidatesTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { team, limit } = parsed.data;
      const res = await backend.listOpportunities({
        ...(team !== undefined ? { team } : {}),
        limit
      });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const candidates = res.value.items.map((item) => ({
        opportunity_id: item.id,
        cluster_id: item.cluster_id,
        rank: item.rank,
        label: item.cluster.label,
        status: item.cluster.status,
        score: item.score,
        ease_score: item.cluster.ease_score,
        task_count: item.cluster.task_count,
        frequency_per_week: item.frequency_per_week,
        avg_minutes: item.avg_minutes,
        weekly_hours: item.cluster.weekly_hours,
        estimated_weekly_savings_hours: item.estimated_weekly_savings_hours,
        why_ranked_high: item.score_breakdown.summary_reason
      }));

      const top = candidates[0];
      const summary =
        candidates.length === 0
          ? `No automation candidates found${team ? ` for team "${team}"` : ""}.`
          : `Found ${candidates.length} automation candidate(s)${team ? ` for ${team}` : ""}. Top candidate: #${top?.rank} "${top?.label}" (${top?.estimated_weekly_savings_hours} hrs/wk est. savings, ease ${top?.ease_score}/5).`;

      return okResult(summary, {
        total: candidates.length,
        ...(team !== undefined ? { team } : {}),
        candidates
      });
    }

    case "get_opportunity_details": {
      const parsed = getOpportunityDetailsTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const res = await backend.getOpportunityDetails(parsed.data.opportunity_id);
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const item = res.value;
      const summary =
        `Opportunity #${item.id} (Rank #${item.rank}): "${item.cluster.label}" [${item.cluster.status}] — ` +
        `${item.cluster.task_count} tasks, ${item.estimated_weekly_savings_hours} hrs/wk est. savings, ease ${item.cluster.ease_score}/5. ` +
        `Includes ${item.sample_activities.length} sample activities.`;

      return okResult(summary, {
        opportunity_id: item.id,
        cluster_id: item.cluster_id,
        rank: item.rank,
        score: item.score,
        estimated_weekly_savings_hours: item.estimated_weekly_savings_hours,
        score_breakdown: item.score_breakdown,
        cluster: {
          id: item.cluster.id,
          label: item.cluster.label,
          summary: item.cluster.summary,
          status: item.cluster.status,
          task_count: item.cluster.task_count,
          total_minutes: item.cluster.total_minutes,
          weekly_hours: item.cluster.weekly_hours,
          ease_score: item.cluster.ease_score,
          rationale: item.cluster.rationale
        },
        sample_activities: item.sample_activities.map((a) => ({
          id: a.id,
          timestamp: a.timestamp,
          team: a.team,
          person: a.person,
          tool_source: a.tool_source,
          title: a.title,
          minutes_spent: a.minutes_spent
        }))
      });
    }

    case "estimate_savings": {
      const parsed = estimateSavingsTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { opportunity_id, hourly_rate, efficiency } = parsed.data;
      const oppRes = await backend.getOpportunityDetails(opportunity_id);
      if (!oppRes.ok) {
        return errResult(toolName, oppRes.error);
      }

      let defaultHourlyRate = 75;
      let buildHours = 8;
      const roiSummaryRes = await backend.getRoiSummary();
      if (roiSummaryRes.ok) {
        defaultHourlyRate = roiSummaryRes.value.config.hourly_rate;
        buildHours = roiSummaryRes.value.config.build_hours;
      }

      const opp = oppRes.value;
      const appliedRate = hourly_rate ?? defaultHourlyRate;
      const appliedEfficiency = efficiency ?? opp.score_breakdown.automation_efficiency;

      const grossWeeklyHours = round2((opp.frequency_per_week * opp.avg_minutes) / 60);
      const weeklyHoursSaved = round2(grossWeeklyHours * appliedEfficiency);
      const annualHoursSaved = round2(weeklyHoursSaved * 52);
      const monthlySavingsUsd = round2(weeklyHoursSaved * 4.33 * appliedRate);
      const annualSavingsUsd = round2(annualHoursSaved * appliedRate);
      const buildCostUsd = round2(buildHours * appliedRate);
      const estimatedRoiMultiple = buildCostUsd > 0 ? round2(annualSavingsUsd / buildCostUsd) : 0;

      const summary =
        `Estimated savings for "${opp.cluster.label}" (#${opp.id}) at $${appliedRate}/hr and ${Math.round(appliedEfficiency * 100)}% efficiency: ` +
        `${weeklyHoursSaved} hrs/wk (${annualHoursSaved} hrs/yr), $${annualSavingsUsd}/yr (~$${monthlySavingsUsd}/mo), ` +
        `build cost $${buildCostUsd} (${estimatedRoiMultiple}x annual ROI).`;

      return okResult(summary, {
        opportunity_id: opp.id,
        cluster_id: opp.cluster_id,
        label: opp.cluster.label,
        assumptions: {
          hourly_rate_usd: appliedRate,
          efficiency: appliedEfficiency,
          build_hours: buildHours
        },
        estimate: {
          gross_weekly_hours: grossWeeklyHours,
          weekly_hours_saved: weeklyHoursSaved,
          annual_hours_saved: annualHoursSaved,
          monthly_savings_usd: monthlySavingsUsd,
          annual_savings_usd: annualSavingsUsd,
          build_cost_usd: buildCostUsd,
          estimated_roi_multiple: estimatedRoiMultiple
        }
      });
    }

    case "get_roi_report": {
      const parsed = getRoiReportTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { cluster_id } = parsed.data;
      if (cluster_id !== undefined) {
        const res = await backend.getClusterRoi(cluster_id);
        if (!res.ok) {
          return errResult(toolName, res.error);
        }
        const r = res.value;
        const summary =
          `ROI report for cluster #${r.cluster.id} "${r.cluster.label}" [${r.cluster.status}] ` +
          `(confidence: ${r.confidence.level}, ${r.metrics.comparison_label}): ` +
          `${r.metrics.automated_runs} runs (${r.metrics.runs_per_week}/wk, ${round2(r.metrics.success_rate * 100)}% success), ` +
          `${r.metrics.hours_saved}h saved, $${r.metrics.annualized_savings}/yr annualized, ${r.metrics.roi}x ROI.`;
        return okResult(summary, r as unknown as Record<string, unknown>);
      }

      const res = await backend.getRoiSummary();
      if (!res.ok) {
        return errResult(toolName, res.error);
      }
      const s = res.value;
      const summary =
        s.total_clusters_automated === 0
          ? "No clusters currently have deployed automations."
          : `Portfolio ROI across ${s.total_clusters_automated} automated cluster(s) (confidence: ${s.confidence.level}, ${s.confidence.comparison_label}): ${s.total_automated_runs} runs (${s.runs_per_week}/wk, ${round2(s.success_rate * 100)}% success), ${s.total_hours_saved}h saved, $${s.total_annualized_savings}/yr annualized, ${s.portfolio_roi}x ROI.`;
      return okResult(summary, s as unknown as Record<string, unknown>);
    }

    case "search_similar_tasks": {
      const parsed = searchSimilarTasksTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { query, limit } = parsed.data;
      const res = await backend.searchSimilarTasks({ query, limit });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const hits = res.value.items;
      const top = hits[0];
      const summary =
        hits.length === 0
          ? `No embedded activities matched "${query}".`
          : `Found ${hits.length} similar task(s) for "${query}". Top match: "${top?.title}" (${top?.team} / ${top?.tool_source}, similarity ${top?.score}).`;

      return okResult(summary, {
        query: res.value.query,
        total: res.value.total,
        matches: hits
      });
    }

    case "list_recent_webhook_events": {
      const parsed = listRecentWebhookEventsTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { limit } = parsed.data;
      const res = await backend.listRecentWebhookEvents({ limit });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const events = res.value.items;
      const validCount = events.filter((e) => e.signature_valid).length;
      const summary =
        events.length === 0
          ? "No webhook events recorded yet."
          : `Returned ${events.length} recent webhook event(s) (${validCount} signature-valid, ${events.length - validCount} rejected).`;

      return okResult(summary, {
        total: res.value.total,
        events
      });
    }

    case "list_repo_issues": {
      const parsed = listRepoIssuesTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { repo, state, label, limit } = parsed.data;
      const res = await backend.listRepoIssues({
        repo,
        state,
        ...(label !== undefined ? { label } : {}),
        limit
      });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const issues = res.value.items;
      const top = issues[0];
      const summary =
        issues.length === 0
          ? `No ${state} issues found in ${repo}${label ? ` with label "${label}"` : ""}.`
          : `Found ${issues.length} ${state} issue(s) in ${repo}${label ? ` (label: ${label})` : ""}. Latest: #${top?.number} "${top?.title}".`;

      return okResult(summary, res.value as unknown as Record<string, unknown>);
    }

    case "summarize_recent_activity": {
      const parsed = summarizeRecentActivityTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { repo, days } = parsed.data;
      const res = await backend.summarizeRecentActivity({ repo, days });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const t = res.value.totals;
      const summary =
        `Activity summary for ${repo} over last ${days} day(s): ` +
        `${t.issues_updated} issue(s) (${t.issues_opened} opened, ${t.issues_closed} closed), ` +
        `${t.pull_requests_updated} PR(s) (${t.pull_requests_merged} merged), ` +
        `${t.commits} commit(s), ${t.unique_contributors} contributor(s), ` +
        `~${t.estimated_active_minutes} estimated active mins.`;

      return okResult(summary, res.value as unknown as Record<string, unknown>);
    }

    case "get_triage_runs": {
      const parsed = getTriageRunsTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      const { limit } = parsed.data;
      const res = await backend.getTriageRuns({ limit });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const s = res.value.summary;
      const summary =
        res.value.total === 0
          ? "No GitHub issue triage runs recorded yet."
          : `Returned ${res.value.total} triage run(s): ${s.executed} executed, ${s.failed} failed, ${s.skipped} skipped (${s.total_minutes_saved} mins saved).`;

      return okResult(summary, res.value as unknown as Record<string, unknown>);
    }

    case "retriage_issue": {
      const parsed = retriageIssueTool.inputSchema.safeParse(rawInput ?? {});
      if (!parsed.success) {
        return errResult(toolName, formatZodIssues(parsed.error.issues));
      }
      if (parsed.data.confirm !== true) {
        return errResult(
          toolName,
          "Confirmation required: pass confirm: true to execute retriage_issue."
        );
      }
      const res = await backend.retriageIssue({
        repo: parsed.data.repo,
        issue_number: parsed.data.issue_number,
        confirm: true
      });
      if (!res.ok) {
        return errResult(toolName, res.error);
      }

      const r = res.value;
      const labelsText = r.applied_labels.length > 0 ? r.applied_labels.join(", ") : "none";
      const summary =
        `${r.dry_run ? "[DRY RUN] " : ""}Re-triaged ${r.repo}#${r.issue_number} "${r.issue_title}": ` +
        `${r.category}/${r.priority} — ${r.one_line_summary} (labels: ${labelsText}, ` +
        `comment_posted=${String(r.comment_posted)}, slack_notified=${String(r.slack_notified)}, ${r.minutes_saved}m saved).`;

      return okResult(summary, r as unknown as Record<string, unknown>);
    }
  }
}

export async function executeSharedTool(
  toolName: string,
  rawInput: unknown,
  backend: AutostepToolsBackend,
  options?: ExecuteSharedToolOptions
): Promise<SharedToolExecutionResult> {
  if (!isAutostepToolName(toolName)) {
    const validNames = Object.keys(SHARED_TOOL_BY_NAME).join(", ");
    return errResult(toolName, `Unknown tool "${toolName}". Valid tools are: ${validNames}.`);
  }

  const toolDef = SHARED_TOOL_BY_NAME[toolName];
  if (!toolDef.annotations.readOnlyHint) {
    if (toolName !== EXPLICIT_WRITE_TOOL_NAME) {
      return errResult(toolName, `Tool "${toolName}" is blocked by read-only enforcement policy.`);
    }
    if (options?.allowWriteTools === false) {
      return errResult(
        toolName,
        `Write tool "${toolName}" is disabled in read-only execution mode.`
      );
    }
  }

  try {
    return await runToolHandler(toolName, rawInput, backend);
  } catch (cause: unknown) {
    return errResult(toolName, cause instanceof Error ? cause.message : String(cause));
  }
}
