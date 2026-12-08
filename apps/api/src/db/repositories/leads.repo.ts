import { desc, eq } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import type { Lead, NewLead } from "../models.js";
import { leads } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

export function findLeadByEmail(
  db: DbExecutor,
  normalizedEmail: string
): Result<Lead | null, RepoError> {
  return tryDb(() => {
    const row = db.select().from(leads).where(eq(leads.email, normalizedEmail)).get();
    return row ?? null;
  });
}

export interface InsertLeadOutcome {
  readonly inserted: boolean;
  readonly lead: Lead;
}

export function insertLeadIfNotExists(
  db: DbExecutor,
  row: NewLead
): Result<InsertLeadOutcome, RepoError> {
  const insertedRes = tryDb(() =>
    db.insert(leads).values(row).onConflictDoNothing({ target: leads.email }).returning().get()
  );
  if (!insertedRes.ok) {
    return insertedRes;
  }

  if (insertedRes.value !== undefined) {
    return ok({ inserted: true, lead: insertedRes.value });
  }

  const existingRes = findLeadByEmail(db, row.email);
  if (!existingRes.ok) {
    return existingRes;
  }
  if (existingRes.value === null) {
    return err(repoErr("constraint", `Lead with email "${row.email}" already exists`));
  }

  return ok({ inserted: false, lead: existingRes.value });
}

export function listLeads(db: DbExecutor, limit = 100): Result<Lead[], RepoError> {
  return tryDb(() =>
    db.select().from(leads).orderBy(desc(leads.createdAt), desc(leads.id)).limit(limit).all()
  );
}
