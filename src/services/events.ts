import type { Event, TimerSegment, TimerangeEvent } from "../types/event";
import { assertUtcTimestamp, toUtcIsoString } from "../utils/dates";
import { createId } from "../utils/ids";
import { validateEvent } from "./validation";

export type EventCommitState = "pending" | "committed";
export type EventChanges<T extends Event> = Partial<
  Omit<T, "id" | "trackerId" | "revision" | "type">
>;

export function createTimestampEvent(
  trackerId: string,
  timestamp: Date | string = new Date(),
): Event & { type: "timestamp" } {
  const event = {
    id: createId(),
    trackerId,
    revision: 1,
    type: "timestamp" as const,
    timestamp: toUtcIsoString(timestamp),
  };
  validateEvent(event);
  return event;
}

export function createNumericEvent(
  trackerId: string,
  value: number,
  timestamp: Date | string = new Date(),
): Event & { type: "numeric" } {
  const event = {
    id: createId(),
    trackerId,
    revision: 1,
    type: "numeric" as const,
    timestamp: toUtcIsoString(timestamp),
    value,
  };
  validateEvent(event);
  return event;
}

export function createTimerangeEvent(
  trackerId: string,
  segments: TimerSegment[],
): TimerangeEvent {
  const event: TimerangeEvent = {
    id: createId(),
    trackerId,
    revision: 1,
    type: "timerange",
    segments,
  };
  validateEvent(event);
  return event;
}

export function editPendingEvent<T extends Event>(
  event: T,
  changes: EventChanges<T>,
  state: EventCommitState,
): T {
  assertPending(state);
  const candidate = {
    ...event,
    ...changes,
    id: event.id,
    trackerId: event.trackerId,
    type: event.type,
    revision: event.revision,
  } as T;
  validateEvent(candidate);

  if (eventContentKey(candidate) === eventContentKey(event)) {
    return event;
  }

  const revised = { ...candidate, revision: event.revision + 1 } as T;
  validateEvent(revised);
  return revised;
}

export function deletePendingEvent<T extends Event>(
  events: readonly T[],
  eventId: string,
  state: EventCommitState,
): T[] {
  assertPending(state);
  const index = events.findIndex((event) => event.id === eventId);
  if (index < 0) {
    throw new Error(`Event ${eventId} was not found.`);
  }
  return [...events.slice(0, index), ...events.slice(index + 1)];
}

function assertPending(state: EventCommitState): void {
  if (state !== "pending") {
    throw new Error("Committed events are immutable.");
  }
}

function eventContentKey(event: Event): string {
  switch (event.type) {
    case "timestamp":
      return JSON.stringify([event.id, event.trackerId, event.type, event.timestamp]);
    case "numeric":
      return JSON.stringify([
        event.id,
        event.trackerId,
        event.type,
        event.timestamp,
        event.value,
      ]);
    case "timerange":
      return JSON.stringify([
        event.id,
        event.trackerId,
        event.type,
        event.segments.map((segment: TimerSegment) => [segment.start, segment.end]),
      ]);
  }
}

