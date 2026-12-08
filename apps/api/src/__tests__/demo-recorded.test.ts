import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  callWithRecordedFallback,
  getRecordedModeStatus,
  resetRecordedMode
} from "../services/demo-recorded.js";

describe("recorded-mode fallback", () => {
  beforeEach(() => {
    resetRecordedMode();
  });

  it("caches a live response and replays it when the next call fails", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "autostep-recorded-"));
    const options = {
      cacheDir,
      key: "issue-acme-repo-1",
      source: "github" as const,
      label: "issue acme/repo#1",
      enabled: true
    };

    const live = await callWithRecordedFallback(options, async () => ({ title: "live" }));
    expect(live).toEqual({ ok: true, value: { title: "live" }, recorded: false });
    expect(getRecordedModeStatus().recorded_mode).toBe(false);

    const replayed = await callWithRecordedFallback(options, async () => {
      throw new Error("network offline");
    });
    expect(replayed).toEqual({ ok: true, value: { title: "live" }, recorded: true });

    const status = getRecordedModeStatus();
    expect(status.recorded_mode).toBe(true);
    expect(status.reasons[0]?.source).toBe("github");
    expect(status.reasons[0]?.detail).toBe("issue acme/repo#1");
  });

  it("surfaces the live error when fallback is disabled or nothing is cached", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "autostep-recorded-"));
    const failure = new Error("offline");

    const disabled = await callWithRecordedFallback(
      { cacheDir, key: "missing", source: "groq", label: "triage", enabled: false },
      async () => {
        throw failure;
      }
    );
    expect(disabled).toEqual({ ok: false, error: failure });
    expect(getRecordedModeStatus().recorded_mode).toBe(false);

    const coldCache = await callWithRecordedFallback(
      { cacheDir, key: "missing", source: "groq", label: "triage", enabled: true },
      async () => {
        throw failure;
      }
    );
    expect(coldCache.ok).toBe(false);
    expect(getRecordedModeStatus().recorded_mode).toBe(false);
  });
});
