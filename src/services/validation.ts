import type { Event, TimerSegment } from "../types/event";
import type {
  NumericAggregation,
  Tracker,
  TrackerType,
} from "../types/tracker";
import { assertUtcTimestamp } from "../utils/dates";

const TRACKER_TYPES: readonly TrackerType[] = ["timestamp", "timerange", "numeric"];
const NUMERIC_AGGREGATIONS: readonly NumericAggregation[] = [
  "sum",
  "average",
  "minimum",
  "maximum",
  "count",
  "latest",
];

export function validateTracker(value: unknown): asserts value is Tracker {
  if (!isRecord(value)) {
    throw new TypeError("Tracker must be an object.");
  }
  assertNonEmptyString(value.id, "Tracker id");
  assertNonEmptyString(value.label, "Tracker label");
  assertUtcTimestamp(value.createdAt, "Tracker createdAt");
  if (!TRACKER_TYPES.includes(value.type as TrackerType)) {
    throw new TypeError(`Unsupported tracker type: ${String(value.type)}.`);
  }
  if (
    value.type === "numeric" &&
    !NUMERIC_AGGREGATIONS.includes(value.aggregation as NumericAggregation)
  ) {
    throw new TypeError("Numeric trackers must specify a valid aggregation.");
  }
  if (value.type !== "numeric" && "aggregation" in value) {
    throw new TypeError("Only numeric trackers may specify an aggregation.");
  }
  if ("unit" in value && typeof value.unit !== "string") {
    throw new TypeError("Tracker unit must be a string when specified.");
  }
}

export function validateEvent(value: unknown): asserts value is Event {
  if (!isRecord(value)) {
    throw new TypeError("Event must be an object.");
  }
  assertNonEmptyString(value.id, "Event id");
  assertNonEmptyString(value.trackerId, "Event trackerId");
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 1) {
    throw new TypeError("Event revision must be a positive integer.");
  }

  switch (value.type) {
    case "timestamp":
      assertUtcTimestamp(value.timestamp, "Event timestamp");
      break;
    case "numeric":
      assertUtcTimestamp(value.timestamp, "Event timestamp");
      if (typeof value.value !== "number" || !Number.isFinite(value.value)) {
        throw new TypeError("Numeric event value must be a finite number.");
      }
      break;
    case "timerange":
      validateSegments(value.segments);
      break;
    default:
      throw new TypeError(`Unsupported event type: ${String(value.type)}.`);
  }
}

export function validateDatabaseContents(
  trackers: readonly unknown[],
  events: readonly unknown[],
): void {
  const trackersById = new Map<string, Tracker>();
  for (const tracker of trackers) {
    validateTracker(tracker);
    if (trackersById.has(tracker.id)) {
      throw new TypeError(`Duplicate tracker id: ${tracker.id}.`);
    }
    trackersById.set(tracker.id, tracker);
  }

  const eventIds = new Set<string>();
  for (const event of events) {
    validateEvent(event);
    if (eventIds.has(event.id)) {
      throw new TypeError(`Duplicate event id: ${event.id}.`);
    }
    eventIds.add(event.id);

    const tracker = trackersById.get(event.trackerId);
    if (!tracker) {
      throw new TypeError(`Event ${event.id} references an unknown tracker.`);
    }
    if (tracker.type !== event.type) {
      throw new TypeError(`Event ${event.id} does not match its tracker type.`);
    }
  }
}

export function validateTimeZone(timeZone: unknown): asserts timeZone is string {
  if (typeof timeZone !== "string" || !timeZone.trim()) {
    throw new TypeError("Database timezone must be an IANA timezone.");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch (error) {
    if (error instanceof RangeError) {
      throw new TypeError(`Unknown IANA timezone: ${timeZone}`);
    }
    throw error;
  }
}

function validateSegments(value: unknown): asserts value is TimerSegment[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("Timerange events must contain at least one segment.");
  }

  let previousEnd: number | undefined;
  for (const segment of value) {
    if (!isRecord(segment)) {
      throw new TypeError("Timer segment must be an object.");
    }
    assertUtcTimestamp(segment.start, "Timer segment start");
    assertUtcTimestamp(segment.end, "Timer segment end");
    const start = Date.parse(segment.start);
    const end = Date.parse(segment.end);
    if (start >= end) {
      throw new TypeError("Timer segment must end after it starts.");
    }
    if (previousEnd !== undefined && start < previousEnd) {
      throw new TypeError("Timer segments must be ordered and cannot overlap.");
    }
    previousEnd = end;
  }
}

function assertNonEmptyString(value: unknown, fieldName: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`${fieldName} must be a non-empty string.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
