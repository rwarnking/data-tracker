import type { Event } from "../types/event";
import type { DatabaseSnapshot } from "../types/database";
import type { Tracker } from "../types/tracker";
import {
  assertUtcTimestamp,
  getZonedDateTimeParts,
  toUtcIsoString,
} from "../utils/dates";
import {
  validateDatabaseContents,
  validateTimeZone,
} from "./validation";

export function createDatabaseSnapshot(
  timezone: string,
  trackers: Tracker[] = [],
  events: Event[] = [],
): DatabaseSnapshot {
  validateTimeZone(timezone);
  validateDatabaseContents(trackers, events);
  return {
    version: 1,
    timezone,
    trackers: [...trackers],
    events: sortEvents(events),
  };
}

export function serializeDatabase(snapshot: DatabaseSnapshot): string {
  if (snapshot.version !== 1) {
    throw new TypeError("Unsupported database version.");
  }
  const validated = createDatabaseSnapshot(
    snapshot.timezone,
    snapshot.trackers,
    snapshot.events,
  );
  const trackers = [...validated.trackers].sort((left, right) =>
    compareStrings(left.id, right.id),
  );
  const events = sortEvents(validated.events);

  return JSON.stringify(
    {
      version: 1,
      timezone: validated.timezone,
      trackers: trackers.map(serializeTracker),
      events: events.map(serializeEvent),
    },
    null,
    2,
  );
}

export function deserializeDatabase(serialized: string): DatabaseSnapshot {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch (error) {
    throw new TypeError("Database data is not valid JSON.", { cause: error });
  }

  if (!isRecord(value) || value.version !== 1) {
    throw new TypeError("Unsupported or invalid database version.");
  }
  if (!Array.isArray(value.trackers) || !Array.isArray(value.events)) {
    throw new TypeError("Database trackers and events must be arrays.");
  }
  validateTimeZone(value.timezone);
  validateDatabaseContents(value.trackers, value.events);

  return createDatabaseSnapshot(
    value.timezone,
    value.trackers,
    value.events,
  );
}

function sortEvents(events: readonly Event[]): Event[] {
  return [...events].sort((left, right) => {
    const timeDifference = eventTime(left) - eventTime(right);
    return timeDifference || compareStrings(left.id, right.id);
  });
}

function eventTime(event: Event): number {
  if (event.type === "timerange") {
    return Date.parse(event.segments[0].start);
  }
  return Date.parse(event.timestamp);
}

function serializeTracker(tracker: Tracker): Tracker {
  if (tracker.type === "numeric") {
    return {
      id: tracker.id,
      label: tracker.label,
      createdAt: toUtcIsoString(tracker.createdAt),
      type: tracker.type,
      aggregation: tracker.aggregation,
      ...(tracker.unit === undefined ? {} : { unit: tracker.unit }),
    };
  }
  return {
    id: tracker.id,
    label: tracker.label,
    createdAt: toUtcIsoString(tracker.createdAt),
    type: tracker.type,
  };
}

function serializeEvent(event: Event): Event {
  switch (event.type) {
    case "timestamp":
      return {
        id: event.id,
        trackerId: event.trackerId,
        revision: event.revision,
        type: event.type,
        timestamp: toUtcIsoString(event.timestamp),
      };
    case "numeric":
      return {
        id: event.id,
        trackerId: event.trackerId,
        revision: event.revision,
        type: event.type,
        timestamp: toUtcIsoString(event.timestamp),
        value: event.value,
      };
    case "timerange":
      return {
        id: event.id,
        trackerId: event.trackerId,
        revision: event.revision,
        type: event.type,
        segments: event.segments.map((segment) => ({
          start: toUtcIsoString(segment.start),
          end: toUtcIsoString(segment.end),
        })),
      };
  }
}

export function getEventCalendarDate(event: Event, timezone: string): string {
  const timestamp =
    event.type === "timerange" ? event.segments[0].start : event.timestamp;
  assertUtcTimestamp(timestamp);
  const parts = getZonedDateTimeParts(timestamp, timezone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
