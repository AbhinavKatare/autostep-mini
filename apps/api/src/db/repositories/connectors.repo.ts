import { eq, sql } from "drizzle-orm";
import { err, type Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import {
  connectorSyncStates,
  type ConnectorSyncState,
  type ConnectorSyncStatus
} from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

export interface UpsertConnectorSyncStateInput {
  readonly connector: string;
  readonly status: ConnectorSyncStatus;
  readonly lastSyncedAt?: string | null;
  readonly lastError?: string | null;
  readonly totalItemsSyncedDelta?: number;
  readonly rateLimitRemaining?: number | null;
  readonly rateLimitResetAt?: string | null;
  readonly metadata?: Record<string, unknown>;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function getConnectorSyncState(
  db: DbExecutor,
  connector: string
): Result<ConnectorSyncState | undefined, RepoError> {
  const trimmed = connector.trim();
  if (trimmed.length === 0) {
    return err(repoErr("invalid_input", "connector name must not be empty"));
  }

  return tryDb(() =>
    db.select().from(connectorSyncStates).where(eq(connectorSyncStates.connector, trimmed)).get()
  );
}

export function upsertConnectorSyncState(
  db: DbExecutor,
  input: UpsertConnectorSyncStateInput
): Result<ConnectorSyncState, RepoError> {
  const connector = input.connector.trim();
  if (connector.length === 0) {
    return err(repoErr("invalid_input", "connector name must not be empty"));
  }

  const delta = input.totalItemsSyncedDelta ?? 0;
  if (!Number.isInteger(delta) || delta < 0) {
    return err(
      repoErr(
        "invalid_input",
        `totalItemsSyncedDelta must be a non-negative integer (got ${delta})`
      )
    );
  }

  const updatedAt = nowIso();
  const metadataJson = input.metadata !== undefined ? JSON.stringify(input.metadata) : undefined;

  return tryDb(() => {
    const existing = db
      .select()
      .from(connectorSyncStates)
      .where(eq(connectorSyncStates.connector, connector))
      .get();

    if (existing === undefined) {
      const inserted = db
        .insert(connectorSyncStates)
        .values({
          connector,
          status: input.status,
          lastSyncedAt: input.lastSyncedAt ?? null,
          lastError: input.lastError ?? null,
          totalItemsSynced: delta,
          rateLimitRemaining: input.rateLimitRemaining ?? null,
          rateLimitResetAt: input.rateLimitResetAt ?? null,
          metadata: metadataJson ?? "{}",
          updatedAt
        })
        .returning()
        .get();
      if (inserted === undefined) {
        throw new Error(`Failed to insert connector sync state for "${connector}"`);
      }
      return inserted;
    }

    const updated = db
      .update(connectorSyncStates)
      .set({
        status: input.status,
        lastSyncedAt: input.lastSyncedAt !== undefined ? input.lastSyncedAt : existing.lastSyncedAt,
        lastError: input.lastError !== undefined ? input.lastError : existing.lastError,
        totalItemsSynced: sql`${connectorSyncStates.totalItemsSynced} + ${delta}`,
        rateLimitRemaining:
          input.rateLimitRemaining !== undefined
            ? input.rateLimitRemaining
            : existing.rateLimitRemaining,
        rateLimitResetAt:
          input.rateLimitResetAt !== undefined ? input.rateLimitResetAt : existing.rateLimitResetAt,
        metadata: metadataJson !== undefined ? metadataJson : existing.metadata,
        updatedAt
      })
      .where(eq(connectorSyncStates.connector, connector))
      .returning()
      .get();

    if (updated === undefined) {
      throw new Error(`Failed to update connector sync state for "${connector}"`);
    }
    return updated;
  });
}

export function markConnectorSyncStarted(
  db: DbExecutor,
  connector: string,
  metadata?: Record<string, unknown>
): Result<ConnectorSyncState, RepoError> {
  return upsertConnectorSyncState(db, {
    connector,
    status: "syncing",
    lastError: null,
    ...(metadata !== undefined ? { metadata } : {})
  });
}

export function markConnectorSyncSuccess(
  db: DbExecutor,
  input: {
    readonly connector: string;
    readonly lastSyncedAt: string;
    readonly itemsDelta: number;
    readonly rateLimitRemaining?: number | null;
    readonly rateLimitResetAt?: string | null;
    readonly metadata?: Record<string, unknown>;
  }
): Result<ConnectorSyncState, RepoError> {
  return upsertConnectorSyncState(db, {
    connector: input.connector,
    status: "ok",
    lastSyncedAt: input.lastSyncedAt,
    lastError: null,
    totalItemsSyncedDelta: input.itemsDelta,
    ...(input.rateLimitRemaining !== undefined
      ? { rateLimitRemaining: input.rateLimitRemaining }
      : {}),
    ...(input.rateLimitResetAt !== undefined ? { rateLimitResetAt: input.rateLimitResetAt } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {})
  });
}

export function markConnectorSyncError(
  db: DbExecutor,
  input: {
    readonly connector: string;
    readonly errorMessage: string;
    readonly rateLimitRemaining?: number | null;
    readonly rateLimitResetAt?: string | null;
    readonly metadata?: Record<string, unknown>;
  }
): Result<ConnectorSyncState, RepoError> {
  return upsertConnectorSyncState(db, {
    connector: input.connector,
    status: "error",
    lastError: input.errorMessage,
    ...(input.rateLimitRemaining !== undefined
      ? { rateLimitRemaining: input.rateLimitRemaining }
      : {}),
    ...(input.rateLimitResetAt !== undefined ? { rateLimitResetAt: input.rateLimitResetAt } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {})
  });
}
