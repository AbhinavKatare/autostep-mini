import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export type RecordedSource = "github" | "groq";

export interface RecordedReason {
  readonly source: RecordedSource;
  readonly detail: string;
  readonly at: string;
}

const MAX_REASONS = 8;
const reasons: RecordedReason[] = [];

/**
 * Mark that a live provider call failed and cached data is being replayed.
 * The state is intentionally process-local: restarting the API clears it.
 */
export function noteRecordedFallback(source: RecordedSource, detail: string): void {
  reasons.push({ source, detail, at: new Date().toISOString() });
  if (reasons.length > MAX_REASONS) {
    reasons.splice(0, reasons.length - MAX_REASONS);
  }
}

export function getRecordedModeStatus(): {
  readonly recorded_mode: boolean;
  readonly reasons: readonly RecordedReason[];
} {
  return { recorded_mode: reasons.length > 0, reasons: [...reasons] };
}

export function resetRecordedMode(): void {
  reasons.length = 0;
}

export function recordedCacheKey(parts: readonly (string | number)[]): string {
  return createHash("sha256").update(parts.join("\0"), "utf8").digest("hex").slice(0, 24);
}

export async function readRecordedJson<T>(
  cacheDir: string | undefined,
  key: string
): Promise<T | undefined> {
  if (cacheDir === undefined) return undefined;
  try {
    const raw = await readFile(resolve(cacheDir, `${key}.json`), "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export async function writeRecordedJson(
  cacheDir: string | undefined,
  key: string,
  value: unknown
): Promise<void> {
  if (cacheDir === undefined) return;
  try {
    await mkdir(cacheDir, { recursive: true });
    await writeFile(resolve(cacheDir, `${key}.json`), JSON.stringify(value), "utf8");
  } catch {
    // Recorded-mode cache failures must never break live execution.
  }
}

export type RecordedCallResult<T> =
  | { readonly ok: true; readonly value: T; readonly recorded: boolean }
  | { readonly ok: false; readonly error: unknown };

export interface RecordedCallOptions {
  readonly cacheDir?: string;
  readonly key: string;
  readonly source: RecordedSource;
  readonly label: string;
  readonly enabled: boolean;
}

/**
 * Run a live call, caching successful responses. When the call fails and a
 * previously cached response exists (and recorded fallback is enabled), replay
 * it and flag the API as running in recorded mode.
 */
export async function callWithRecordedFallback<T>(
  options: RecordedCallOptions,
  live: () => Promise<T>
): Promise<RecordedCallResult<T>> {
  try {
    const value = await live();
    await writeRecordedJson(options.cacheDir, options.key, value);
    return { ok: true, value, recorded: false };
  } catch (error) {
    if (options.enabled && options.cacheDir !== undefined) {
      const cached = await readRecordedJson<T>(options.cacheDir, options.key);
      if (cached !== undefined) {
        noteRecordedFallback(options.source, options.label);
        return { ok: true, value: cached, recorded: true };
      }
    }
    return { ok: false, error };
  }
}
