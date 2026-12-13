import type { Event, TimerSegment } from "./event";
import type { DatabaseSnapshot } from "./database";
import type { TimerSession } from "../services/timerSession";
import type { Tracker } from "./tracker";

export type LocalEventStatus = "pending" | "committed";
export type HourFormat = "system" | "12" | "24";

export interface LocalEventRecord {
  event: Event;
  status: LocalEventStatus;
}

export interface LocalActivityEntry {
  id: string;
  action: "edited" | "deleted";
  event: Event;
  recordedAt: string;
}

export interface LocalDatabaseState {
  version: 1;
  timezone: string;
  hourFormat?: HourFormat;
  trackers: Tracker[];
  events: LocalEventRecord[];
  timerSessions: TimerSession[];
  activity: LocalActivityEntry[];
}

export type LocalEventUpdate =
  | { type: "timestamp"; timestamp: string }
  | { type: "numeric"; timestamp: string; value: number }
  | { type: "timerange"; segments: TimerSegment[] };

export function toDatabaseSnapshot(state: LocalDatabaseState): DatabaseSnapshot {
  return {
    version: 1,
    timezone: state.timezone,
    trackers: state.trackers,
    events: state.events.map(({ event }) => event),
  };
}
