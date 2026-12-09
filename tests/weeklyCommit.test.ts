import { describe, expect, it } from "vitest";
import {
  WEEKLY_COMMIT_RETRY_INTERVAL_MS,
  WeeklyCommitScheduler,
} from "../src/services/weeklyCommit";

describe("weekly commit scheduler", () => {
  it("attempts due commits when ready and retries no more often than every two hours", () => {
    const scheduler = new WeeklyCommitScheduler();
    const now = 1_000;
    const state = {
      due: true,
      connectionReady: true,
      loading: false,
      busy: false,
      now,
    };

    expect(scheduler.shouldAttempt(state)).toBe(true);
    scheduler.recordAttempt(now);
    expect(
      scheduler.shouldAttempt({
        ...state,
        now: now + WEEKLY_COMMIT_RETRY_INTERVAL_MS - 1,
      }),
    ).toBe(false);
    expect(
      scheduler.shouldAttempt({
        ...state,
        now: now + WEEKLY_COMMIT_RETRY_INTERVAL_MS,
      }),
    ).toBe(true);
  });

  it("does not attempt while the app is loading, disconnected, busy, or not due", () => {
    const scheduler = new WeeklyCommitScheduler();
    const state = {
      due: true,
      connectionReady: true,
      loading: false,
      busy: false,
      now: 1_000,
    };

    expect(scheduler.shouldAttempt({ ...state, due: false })).toBe(false);
    expect(scheduler.shouldAttempt({ ...state, connectionReady: false })).toBe(false);
    expect(scheduler.shouldAttempt({ ...state, loading: true })).toBe(false);
    expect(scheduler.shouldAttempt({ ...state, busy: true })).toBe(false);
  });
});
