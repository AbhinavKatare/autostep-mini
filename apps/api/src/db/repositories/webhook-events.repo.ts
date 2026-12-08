import { and, asc, desc, eq, isNotNull, isNull, type SQL } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { Db, DbExecutor } from "../client.js";
import type { NewWebhookEvent, WebhookEvent } from "../models.js";
import { webhookEvents } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

const DEFAULT_WEBHOOK_LIMIT = 50;

export function insertWebhookEvent(
  db: DbExecutor,
  row: NewWebhookEvent
): Result<WebhookEvent, RepoError> {
  return tryDb(() => {
    const inserted = db.insert(webhookEvents).values(row).returning().get();
    if (inserted === undefined) {
      throw new Error("Failed to insert webhook event");
    }
    return inserted;
  });
}

export interface GitHubDeliveryRecordOutcome {
  readonly event: WebhookEvent;
  readonly duplicateOfEventId: number | null;
}

/**
 * Atomically checks `X-GitHub-Delivery` idempotency and logs the incoming delivery in
 * `webhook_events` within a single SQLite transaction. Duplicates are recorded for auditability
 * with `duplicate_ignored` status so callers skip duplicate async processing.
 */
export function recordGitHubWebhookDeliveryTransactional(
  db: Db,
  input: {
    readonly deliveryId: string;
    readonly eventType: string;
    readonly payload: unknown;
  }
): Result<GitHubDeliveryRecordOutcome, RepoError> {
  return tryDb(() =>
    db.transaction((tx) => {
      const existing = tx
        .select()
        .from(webhookEvents)
        .where(
          and(
            eq(webhookEvents.source, "github"),
            eq(webhookEvents.deliveryId, input.deliveryId),
            eq(webhookEvents.signatureValid, true)
          )
        )
        .orderBy(asc(webhookEvents.id))
        .get();

      if (existing !== undefined) {
        const duplicateRow = tx
          .insert(webhookEvents)
          .values({
            source: "github",
            deliveryId: input.deliveryId,
            payload: input.payload,
            signatureValid: true,
            processedAt: new Date().toISOString(),
            result: {
              status: "duplicate_ignored",
              event: input.eventType,
              delivery_id: input.deliveryId,
              duplicate_of_event_id: existing.id
            }
          })
          .returning()
          .get();

        if (duplicateRow === undefined) {
          throw new Error("Failed to record duplicate GitHub webhook delivery");
        }
        return {
          event: duplicateRow,
          duplicateOfEventId: existing.id
        };
      }

      const freshRow = tx
        .insert(webhookEvents)
        .values({
          source: "github",
          deliveryId: input.deliveryId,
          payload: input.payload,
          signatureValid: true,
          processedAt: null,
          result: null
        })
        .returning()
        .get();

      if (freshRow === undefined) {
        throw new Error("Failed to record GitHub webhook delivery");
      }
      return {
        event: freshRow,
        duplicateOfEventId: null
      };
    })
  );
}

export function markWebhookEventProcessed(
  db: DbExecutor,
  id: number,
  result: unknown,
  at: string = new Date().toISOString()
): Result<WebhookEvent, RepoError> {
  const res = tryDb(() =>
    db
      .update(webhookEvents)
      .set({ processedAt: at, result })
      .where(eq(webhookEvents.id, id))
      .returning()
      .get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `WebhookEvent ${id} not found`));
  }
  return ok(res.value);
}

export interface ListWebhookEventsOptions {
  readonly source?: string;
  readonly limit?: number;
}

export function listWebhookEvents(
  db: DbExecutor,
  opts?: ListWebhookEventsOptions
): Result<WebhookEvent[], RepoError> {
  const limit = opts?.limit ?? DEFAULT_WEBHOOK_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    return err(repoErr("invalid_input", `limit must be an integer >= 1 (got ${limit})`));
  }

  const conditions: (SQL | undefined)[] = [
    opts?.source !== undefined ? eq(webhookEvents.source, opts.source) : undefined
  ];

  return tryDb(() =>
    db
      .select()
      .from(webhookEvents)
      .where(and(...conditions))
      .orderBy(desc(webhookEvents.id))
      .limit(limit)
      .all()
  );
}

export function listUnprocessedWebhookEvents(db: DbExecutor): Result<WebhookEvent[], RepoError> {
  return tryDb(() =>
    db
      .select()
      .from(webhookEvents)
      .where(isNull(webhookEvents.processedAt))
      .orderBy(asc(webhookEvents.id))
      .all()
  );
}

export function listProcessedValidWebhookEvents(db: DbExecutor): Result<WebhookEvent[], RepoError> {
  return tryDb(() =>
    db
      .select()
      .from(webhookEvents)
      .where(and(eq(webhookEvents.signatureValid, true), isNotNull(webhookEvents.processedAt)))
      .orderBy(asc(webhookEvents.processedAt), asc(webhookEvents.id))
      .all()
  );
}
