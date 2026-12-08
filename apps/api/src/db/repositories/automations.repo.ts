import { and, asc, eq, isNotNull, type SQL } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import type { Automation, NewAutomation } from "../models.js";
import { automations } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

export function createAutomation(
  db: DbExecutor,
  row: NewAutomation
): Result<Automation, RepoError> {
  return tryDb(() => {
    const inserted = db.insert(automations).values(row).returning().get();
    if (inserted === undefined) {
      throw new Error("Failed to insert automation");
    }
    return inserted;
  });
}

export function getAutomation(db: DbExecutor, id: number): Result<Automation, RepoError> {
  const res = tryDb(() => db.select().from(automations).where(eq(automations.id, id)).get());
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `Automation ${id} not found`));
  }
  return ok(res.value);
}

export interface ListAutomationsOptions {
  readonly clusterId?: number;
  readonly enabled?: boolean;
}

export function listAutomations(
  db: DbExecutor,
  opts?: ListAutomationsOptions
): Result<Automation[], RepoError> {
  const conditions: (SQL | undefined)[] = [
    opts?.clusterId !== undefined ? eq(automations.clusterId, opts.clusterId) : undefined,
    opts?.enabled !== undefined ? eq(automations.enabled, opts.enabled) : undefined
  ];

  return tryDb(() =>
    db
      .select()
      .from(automations)
      .where(and(...conditions))
      .orderBy(asc(automations.id))
      .all()
  );
}

export function setAutomationEnabled(
  db: DbExecutor,
  id: number,
  enabled: boolean
): Result<Automation, RepoError> {
  const res = tryDb(() =>
    db.update(automations).set({ enabled }).where(eq(automations.id, id)).returning().get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `Automation ${id} not found`));
  }
  return ok(res.value);
}

export function markAutomationDeployed(
  db: DbExecutor,
  id: number,
  at: string = new Date().toISOString()
): Result<Automation, RepoError> {
  const res = tryDb(() =>
    db
      .update(automations)
      .set({ deployedAt: at, enabled: true })
      .where(eq(automations.id, id))
      .returning()
      .get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErrorToNotFound(id));
  }
  return ok(res.value);
}

function repoErrorToNotFound(id: number): RepoError {
  return repoErr("not_found", `Automation ${id} not found`);
}

export function listDeployedAutomations(db: DbExecutor): Result<Automation[], RepoError> {
  return tryDb(() =>
    db
      .select()
      .from(automations)
      .where(isNotNull(automations.deployedAt))
      .orderBy(asc(automations.deployedAt), asc(automations.id))
      .all()
  );
}
