import { desc, eq, inArray } from "drizzle-orm";
import type { Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import type { AutomationRun, NewAutomationRun } from "../models.js";
import { automationRuns, automations } from "../schema.js";
import { tryDb, type RepoError } from "./errors.js";

export function insertAutomationRun(
  db: DbExecutor,
  row: NewAutomationRun
): Result<AutomationRun, RepoError> {
  return tryDb(() => {
    const inserted = db.insert(automationRuns).values(row).returning().get();
    if (inserted === undefined) {
      throw new Error("Failed to insert automation_run");
    }
    return inserted;
  });
}

export interface ListAutomationRunsOptions {
  readonly automationId?: number;
  readonly limit?: number;
}

export function listAutomationRuns(
  db: DbExecutor,
  opts: ListAutomationRunsOptions = {}
): Result<AutomationRun[], RepoError> {
  const limit = opts.limit ?? 50;
  return tryDb(() => {
    const baseQuery = db.select().from(automationRuns);
    const filtered =
      opts.automationId !== undefined
        ? baseQuery.where(eq(automationRuns.automationId, opts.automationId))
        : baseQuery;
    return filtered.orderBy(desc(automationRuns.ranAt), desc(automationRuns.id)).limit(limit).all();
  });
}

export function listAutomationRunsByAutomationIds(
  db: DbExecutor,
  automationIds: readonly number[]
): Result<AutomationRun[], RepoError> {
  if (automationIds.length === 0) {
    return { ok: true, value: [] };
  }
  return tryDb(() =>
    db
      .select()
      .from(automationRuns)
      .where(inArray(automationRuns.automationId, [...automationIds]))
      .orderBy(desc(automationRuns.ranAt), desc(automationRuns.id))
      .all()
  );
}

export function listRunsByAutomationType(
  db: DbExecutor,
  automationType: string,
  limit = 20
): Result<AutomationRun[], RepoError> {
  return tryDb(() =>
    db
      .select({
        id: automationRuns.id,
        automationId: automationRuns.automationId,
        webhookEventId: automationRuns.webhookEventId,
        leadId: automationRuns.leadId,
        status: automationRuns.status,
        minutesSaved: automationRuns.minutesSaved,
        slackNotified: automationRuns.slackNotified,
        details: automationRuns.details,
        ranAt: automationRuns.ranAt
      })
      .from(automationRuns)
      .innerJoin(automations, eq(automationRuns.automationId, automations.id))
      .where(eq(automations.type, automationType))
      .orderBy(desc(automationRuns.ranAt), desc(automationRuns.id))
      .limit(limit)
      .all()
  );
}
