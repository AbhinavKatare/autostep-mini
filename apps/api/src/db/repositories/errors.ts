import { err, ok, type Result } from "../../result.js";

export type RepoErrorKind = "not_found" | "constraint" | "invalid_input" | "db";

export interface RepoError {
  readonly kind: RepoErrorKind;
  readonly message: string;
  readonly cause?: unknown;
}

export function repoErr(kind: RepoErrorKind, message: string, cause?: unknown): RepoError {
  if (cause !== undefined) {
    return { kind, message, cause };
  }
  return { kind, message };
}

function hasSqliteConstraintCode(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  const code = (cause as { readonly code?: unknown }).code;
  return typeof code === "string" && code.startsWith("SQLITE_CONSTRAINT");
}

export function tryDb<T>(fn: () => T): Result<T, RepoError> {
  try {
    return ok(fn());
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const kind: RepoErrorKind = hasSqliteConstraintCode(cause) ? "constraint" : "db";
    return err(repoErr(kind, message, cause));
  }
}
