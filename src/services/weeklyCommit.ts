export const WEEKLY_COMMIT_RETRY_INTERVAL_MS = 2 * 60 * 60 * 1000;

export interface WeeklyCommitAttemptState {
  due: boolean;
  connectionReady: boolean;
  loading: boolean;
  busy: boolean;
  now: number;
}

export class WeeklyCommitScheduler {
  private lastAttemptAt = Number.NEGATIVE_INFINITY;

  shouldAttempt(state: WeeklyCommitAttemptState): boolean {
    return (
      state.due &&
      state.connectionReady &&
      !state.loading &&
      !state.busy &&
      state.now - this.lastAttemptAt >= WEEKLY_COMMIT_RETRY_INTERVAL_MS
    );
  }

  recordAttempt(timestamp: number): void {
    this.lastAttemptAt = timestamp;
  }
}
