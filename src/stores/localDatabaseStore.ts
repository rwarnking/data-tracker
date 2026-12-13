import { shallowRef } from "vue";
import type { Event } from "../types/event";
import type {
  LocalDatabaseState,
  LocalEventRecord,
  LocalEventUpdate,
  HourFormat,
} from "../types/localDatabase";
import type { NewTracker, Tracker } from "../types/tracker";
import {
  createNumericEvent,
  createTimestampEvent,
  deletePendingEvent,
  editPendingEvent,
} from "../services/events";
import type { LocalDatabaseStorage } from "../services/localDatabaseStorage";
import { createTracker, sameTrackerMetadata } from "../services/trackers";
import {
  pauseTimerSession,
  resumeTimerSession,
  startTimerSession,
  stopTimerSession,
  type TimerSession,
} from "../services/timerSession";
import { createDatabaseSnapshot } from "../services/database";
import { createId } from "../utils/ids";
import { assertUtcTimestamp } from "../utils/dates";
import type { DatabaseSnapshot } from "../types/database";

export class LocalDatabaseStore {
  readonly state = shallowRef<LocalDatabaseState | null>(null);
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly storage: LocalDatabaseStorage) {}

  flush(): Promise<void> {
    return this.writeQueue;
  }

  async initialize(): Promise<void> {
    let state = await this.storage.load();
    if (state === undefined) {
      ({ state } = await this.storage.update((current) => {
        const next =
          current === undefined ? createEmptyLocalDatabaseState() : current;
        validateLocalDatabaseState(next);
        return { state: next, result: undefined };
      }));
    } else {
      validateLocalDatabaseState(state);
    }
    this.state.value = state;
  }

  addTracker(definition: NewTracker): Promise<Tracker> {
    return this.update((state) => {
      const tracker = createTracker(definition);
      state.trackers.push(tracker);
      return tracker;
    });
  }

  addEvent(event: Event): Promise<LocalEventRecord> {
    return this.update((state) => {
      const record: LocalEventRecord = { event, status: "pending" };
      state.events.push(record);
      return record;
    });
  }

  importData(
    trackers: readonly Tracker[],
    events: readonly Event[],
  ): Promise<{ trackersAdded: number; eventsAdded: number }> {
    return this.update((state) => {
      const trackersById = new Map(state.trackers.map((tracker) => [tracker.id, tracker]));
      const importedTrackerIds = new Set<string>();
      let trackersAdded = 0;
      for (const tracker of trackers) {
        if (importedTrackerIds.has(tracker.id)) {
          throw new Error(`Import contains duplicate tracker ID ${tracker.id}.`);
        }
        importedTrackerIds.add(tracker.id);
        const existing = trackersById.get(tracker.id);
        if (existing) {
          if (!sameTrackerMetadata(existing, tracker)) {
            throw new Error(`Tracker ID ${tracker.id} conflicts with local metadata.`);
          }
          continue;
        }
        trackersById.set(tracker.id, tracker);
        state.trackers.push(tracker);
        trackersAdded += 1;
      }

      const eventIds = new Set(state.events.map(({ event }) => event.id));
      for (const event of events) {
        if (eventIds.has(event.id)) {
          throw new Error(`Import event ID ${event.id} already exists in this database.`);
        }
        eventIds.add(event.id);
        state.events.push({ event, status: "pending" });
      }
      return { trackersAdded, eventsAdded: events.length };
    });
  }

  async trackNow(trackerId: string, value?: number): Promise<Event> {
    const tracker = this.requireTracker(trackerId);
    if (tracker.type === "timestamp") {
      const { event } = await this.addEvent(createTimestampEvent(trackerId));
      return event;
    }
    if (tracker.type === "numeric") {
      if (value === undefined || !Number.isFinite(value)) {
        throw new TypeError("Enter a valid numeric value.");
      }
      const { event } = await this.addEvent(createNumericEvent(trackerId, value));
      return event;
    }
    throw new TypeError("Timerange events must use the timer controls.");
  }

  startTimer(trackerId: string, startedAt: Date | string = new Date()): Promise<TimerSession> {
    return this.update((state) => {
      const tracker = findTracker(state, trackerId);
      if (tracker.type !== "timerange") {
        throw new TypeError("Only timerange trackers can start a timer.");
      }
      if (state.timerSessions.some((session) => session.trackerId === trackerId)) {
        throw new Error("This tracker already has an active timer session on this device.");
      }
      const session = startTimerSession(trackerId, startedAt);
      state.timerSessions.push(session);
      return session;
    });
  }

  pauseTimer(trackerId: string, pausedAt: Date | string = new Date()): Promise<TimerSession> {
    return this.update((state) => {
      const index = findTimerSessionIndex(state, trackerId);
      const session = pauseTimerSession(state.timerSessions[index], pausedAt);
      state.timerSessions[index] = session;
      return session;
    });
  }

  resumeTimer(trackerId: string, resumedAt: Date | string = new Date()): Promise<TimerSession> {
    return this.update((state) => {
      const index = findTimerSessionIndex(state, trackerId);
      const session = resumeTimerSession(state.timerSessions[index], resumedAt);
      state.timerSessions[index] = session;
      return session;
    });
  }

  stopTimer(trackerId: string, stoppedAt: Date | string = new Date()): Promise<Event> {
    return this.update((state) => {
      const index = findTimerSessionIndex(state, trackerId);
      const event = stopTimerSession(state.timerSessions[index], stoppedAt);
      state.timerSessions.splice(index, 1);
      state.events.push({ event, status: "pending" });
      return event;
    });
  }

  editEvent(eventId: string, update: LocalEventUpdate): Promise<Event> {
    return this.update((state) => {
      const record = findEventRecord(state, eventId);
      assertPending(record.status);

      let updated: Event;
      switch (record.event.type) {
        case "timestamp":
          if (update.type !== "timestamp") {
            throw new TypeError("Event type cannot be changed.");
          }
          updated = editPendingEvent(
            record.event,
            { timestamp: update.timestamp },
            record.status,
          );
          break;
        case "numeric":
          if (update.type !== "numeric") {
            throw new TypeError("Event type cannot be changed.");
          }
          updated = editPendingEvent(
            record.event,
            { timestamp: update.timestamp, value: update.value },
            record.status,
          );
          break;
        case "timerange":
          if (update.type !== "timerange") {
            throw new TypeError("Event type cannot be changed.");
          }
          updated = editPendingEvent(
            record.event,
            { segments: update.segments },
            record.status,
          );
          break;
      }

      if (updated !== record.event) {
        record.event = updated;
        state.activity.unshift({
          id: createId(),
          action: "edited",
          event: updated,
          recordedAt: new Date().toISOString(),
        });
      }
      return updated;
    });
  }

  deleteEvent(eventId: string): Promise<void> {
    return this.update((state) => {
      const record = findEventRecord(state, eventId);
      assertPending(record.status);
      const remainingIds = new Set(
        deletePendingEvent(
          state.events.map(({ event }) => event),
          eventId,
          record.status,
        ).map((event) => event.id),
      );
      state.events = state.events.filter(({ event }) => remainingIds.has(event.id));
      state.activity.unshift({
        id: createId(),
        action: "deleted",
        event: record.event,
        recordedAt: new Date().toISOString(),
      });
    });
  }

  setTimezone(timezone: string, hourFormat?: HourFormat): Promise<void> {
    return this.update((state) => {
      createDatabaseSnapshot(timezone, state.trackers, state.events.map(({ event }) => event));
      state.timezone = timezone;
      if (hourFormat !== undefined) {
        state.hourFormat = hourFormat;
      }
    });
  }

  mergeRemoteSnapshot(
    snapshot: DatabaseSnapshot,
    preserveLocalTimezone = false,
  ): Promise<void> {
    return this.update((state) => {
      const remote = createDatabaseSnapshot(
        snapshot.timezone,
        snapshot.trackers,
        snapshot.events,
      );
      const trackers = new Map(state.trackers.map((tracker) => [tracker.id, tracker]));
      for (const tracker of remote.trackers) {
        const existing = trackers.get(tracker.id);
        if (existing && JSON.stringify(existing) !== JSON.stringify(tracker)) {
          throw new Error(
            `Tracker ${tracker.id} differs between local and remote data. Local changes were kept.`,
          );
        }
        trackers.set(tracker.id, tracker);
      }

      const remoteEvents = new Map(remote.events.map((event) => [event.id, event]));
      const deletedEventIds = new Set(
        state.activity
          .filter((entry) => entry.action === "deleted")
          .map((entry) => entry.event.id),
      );
      const reintroducedDeletedEvent = remote.events.find((event) =>
        deletedEventIds.has(event.id),
      );
      if (reintroducedDeletedEvent) {
        throw new Error(
          `Event ${reintroducedDeletedEvent.id} was deleted locally but exists remotely. Local history was kept; resolve this synchronization conflict before retrying.`,
        );
      }

      const mergedEvents = new Map<string, LocalEventRecord>(
        remote.events.map((event) => [event.id, { event, status: "committed" as const }]),
      );
      for (const record of state.events) {
        const remoteEvent = remoteEvents.get(record.event.id);
        if (remoteEvent) {
          if (serializeEventContent(remoteEvent) === serializeEventContent(record.event)) {
            continue;
          }
          if (record.status === "committed") {
            throw new Error(
              `Committed event ${record.event.id} differs from remote data. Local changes were kept.`,
            );
          }
          const replacement = { ...record.event, id: createId(), revision: 1 };
          mergedEvents.set(replacement.id, { event: replacement, status: "pending" });
          continue;
        }
        if (record.status === "committed") {
          throw new Error(
            `Committed event ${record.event.id} is missing remotely. Local history was kept; resolve this synchronization conflict before retrying.`,
          );
        }
        mergedEvents.set(record.event.id, record);
      }

      state.timezone = preserveLocalTimezone ? state.timezone : remote.timezone;
      state.trackers = [...trackers.values()];
      state.events = [...mergedEvents.values()];
      const trackerIds = new Set(state.trackers.map((tracker) => tracker.id));
      state.timerSessions = state.timerSessions.filter((session) =>
        trackerIds.has(session.trackerId),
      );
    });
  }

  markEventsCommitted(events: readonly Event[]): Promise<void> {
    const includedEvents = new Map(events.map((event) => [event.id, JSON.stringify(event)]));
    return this.update((state) => {
      state.events = state.events.map((record) =>
        includedEvents.get(record.event.id) === JSON.stringify(record.event)
          ? { ...record, status: "committed" }
          : record,
      );
    });
  }

  private requireTracker(trackerId: string): Tracker {
    const state = this.state.value;
    if (!state) {
      throw new Error("Local data has not been initialized.");
    }
    return findTracker(state, trackerId);
  }

  private update<T>(mutate: (state: LocalDatabaseState) => T): Promise<T> {
    const operation = this.writeQueue.then(async () => {
      const { state: next, result } = await this.storage.update((current) => {
        if (!current) {
          throw new Error("Local data has not been initialized.");
        }
        const updated = cloneState(current);
        const result = mutate(updated);
        validateLocalDatabaseState(updated);
        return { state: updated, result };
      });
      this.state.value = next;
      return result;
    });

    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
}

export function createEmptyLocalDatabaseState(
  timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
): LocalDatabaseState {
  return {
    version: 1,
    timezone,
    trackers: [],
    events: [],
    timerSessions: [],
    activity: [],
  };
}

function validateLocalDatabaseState(state: LocalDatabaseState): void {
  if (!state || state.version !== 1) {
    throw new TypeError("Unsupported or invalid local database state.");
  }
  if (state.hourFormat !== undefined && !["system", "12", "24"].includes(state.hourFormat)) {
    throw new TypeError("Hour format must be system, 12, or 24.");
  }
  createDatabaseSnapshot(
    state.timezone,
    state.trackers,
    state.events.map(({ event }) => event),
  );

  const trackerTypes = new Map(state.trackers.map((tracker) => [tracker.id, tracker.type]));
  for (const record of state.events) {
    if (record.status !== "pending" && record.status !== "committed") {
      throw new TypeError("Local event state must be pending or committed.");
    }
  }

  const sessionTrackers = new Set<string>();
  for (const session of state.timerSessions) {
    if (trackerTypes.get(session.trackerId) !== "timerange") {
      throw new TypeError("A local timer session must reference a timerange tracker.");
    }
    if (sessionTrackers.has(session.trackerId)) {
      throw new TypeError("Only one timer session per tracker can be active on this device.");
    }
    sessionTrackers.add(session.trackerId);
    validateTimerSession(session);
  }

  for (const entry of state.activity) {
    assertUtcTimestamp(entry.recordedAt, "Activity timestamp");
  }
}

function validateTimerSession(session: TimerSession): void {
  if (!session.id.trim() || !session.trackerId.trim() || session.revision < 1) {
    throw new TypeError("Invalid local timer session.");
  }
  let previousEnd: number | undefined;
  for (const segment of session.segments) {
    assertUtcTimestamp(segment.start, "Timer segment start");
    assertUtcTimestamp(segment.end, "Timer segment end");
    const start = Date.parse(segment.start);
    const end = Date.parse(segment.end);
    if (start >= end || (previousEnd !== undefined && start < previousEnd)) {
      throw new TypeError("Invalid completed timer segment.");
    }
    previousEnd = end;
  }
  if (session.activeSegmentStart) {
    assertUtcTimestamp(session.activeSegmentStart, "Active timer segment start");
    if (
      previousEnd !== undefined &&
      Date.parse(session.activeSegmentStart) < previousEnd
    ) {
      throw new TypeError("An active timer segment cannot precede a completed segment.");
    }
  } else if (session.segments.length === 0) {
    throw new TypeError("A paused timer session must contain a completed segment.");
  }
}

function findTracker(state: LocalDatabaseState, trackerId: string): Tracker {
  const tracker = state.trackers.find((item) => item.id === trackerId);
  if (!tracker) {
    throw new Error(`Tracker ${trackerId} was not found.`);
  }
  return tracker;
}

function findTimerSessionIndex(state: LocalDatabaseState, trackerId: string): number {
  const index = state.timerSessions.findIndex((session) => session.trackerId === trackerId);
  if (index < 0) {
    throw new Error("No timer session exists for this tracker.");
  }
  return index;
}

function findEventRecord(state: LocalDatabaseState, eventId: string): LocalEventRecord {
  const record = state.events.find((item) => item.event.id === eventId);
  if (!record) {
    throw new Error(`Event ${eventId} was not found.`);
  }
  return record;
}

function assertPending(state: string): asserts state is "pending" {
  if (state !== "pending") {
    throw new Error("Committed events are immutable.");
  }
}

function cloneState(state: LocalDatabaseState): LocalDatabaseState {
  return JSON.parse(JSON.stringify(state)) as LocalDatabaseState;
}

function serializeEventContent(event: Event): string {
  const { id: _id, ...content } = event;
  return JSON.stringify(content);
}
