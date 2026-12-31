import { describe, expect, test } from "bun:test";
import {
  INITIAL_SLOW_MUTE_QUEUE_STATE,
  SLOW_MUTE_MIN_INTERVAL_MS,
  canProcessNextSlowMute,
  enqueueSlowMuteIds,
  recordSlowMuteOutcome,
} from "../src/slowMuteQueue";

describe("slowMuteQueue", () => {
  test("deduplicates enqueued IDs and enforces >=30s rate limit", () => {
    let state = enqueueSlowMuteIds(INITIAL_SLOW_MUTE_QUEUE_STATE, [
      "100",
      "200",
      "100",
    ]);
    expect(state.pendingIds).toEqual(["100", "200"]);

    const now = 1_000_000;
    expect(canProcessNextSlowMute(state, now)).toEqual({
      ready: true,
      nextTargetId: "100",
    });

    state = recordSlowMuteOutcome(state, "100", { ok: true, status: 200 }, now);
    expect(state.syncedIds).toEqual(["100"]);
    expect(state.pendingIds).toEqual(["200"]);

    // Too soon (< 30s)
    expect(canProcessNextSlowMute(state, now + 10_000).ready).toBe(false);
    expect(canProcessNextSlowMute(state, now + 10_000).reason).toBe("rate_limited");

    // Ready after >= 30s
    expect(canProcessNextSlowMute(state, now + SLOW_MUTE_MIN_INTERVAL_MS)).toEqual({
      ready: true,
      nextTargetId: "200",
    });

    // Already synced ID is not re-enqueued
    state = enqueueSlowMuteIds(state, ["100", "300"]);
    expect(state.pendingIds).toEqual(["200", "300"]);
  });

  test("auto-pauses with exponential backoff on 429 or 403", () => {
    const now = 2_000_000;
    let state = enqueueSlowMuteIds(INITIAL_SLOW_MUTE_QUEUE_STATE, ["500"]);

    state = recordSlowMuteOutcome(
      state,
      "500",
      { ok: false, status: 429, error: "Rate limited" },
      now,
    );
    expect(state.consecutiveErrors).toBe(1);
    expect(state.pausedUntil).toBe(now + 5 * 60_000);
    expect(canProcessNextSlowMute(state, now + 60_000).reason).toBe("backoff_paused");

    // Second 403 doubles backoff to 10m
    const t2 = state.pausedUntil + 1000;
    state = recordSlowMuteOutcome(state, "500", { ok: false, status: 403 }, t2);
    expect(state.consecutiveErrors).toBe(2);
    expect(state.pausedUntil).toBe(t2 + 10 * 60_000);
  });
});
