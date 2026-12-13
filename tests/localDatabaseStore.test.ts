import { describe, expect, it } from "vitest";
import type { LocalDatabaseState } from "../src/types/localDatabase";
import type { LocalDatabaseStorage } from "../src/services/localDatabaseStorage";
import { LocalDatabaseStore, createEmptyLocalDatabaseState } from "../src/stores/localDatabaseStore";
import { createTimestampEvent } from "../src/services/events";
import { createDatabaseSnapshot } from "../src/services/database";

class MemoryStorage implements LocalDatabaseStorage {
  state?: LocalDatabaseState;
  failUpdate = false;

  async load(): Promise<LocalDatabaseState | undefined> {
    return this.state ? structuredClone(this.state) : undefined;
  }

  async update<T>(
    mutate: (
      state: LocalDatabaseState | undefined,
    ) => { state: LocalDatabaseState; result: T },
  ): Promise<{ state: LocalDatabaseState; result: T }> {
    if (this.failUpdate) {
      throw new Error("storage write failed");
    }
    const updated = mutate(
      this.state ? structuredClone(this.state) : undefined,
    );
    this.state = structuredClone(updated.state);
    return { state: structuredClone(updated.state), result: updated.result };
  }
}

describe("local database store", () => {
  it("persists clock preferences without adding them to synced snapshots", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    await store.setTimezone("UTC", "24");
    const reopened = new LocalDatabaseStore(storage);
    await reopened.initialize();
    expect(reopened.state.value?.hourFormat).toBe("24");
    await reopened.mergeRemoteSnapshot(createDatabaseSnapshot("Europe/Berlin"));
    expect(reopened.state.value?.hourFormat).toBe("24");
    await expect(reopened.setTimezone("invalid-zone", "12")).rejects.toThrow();
    expect(reopened.state.value?.hourFormat).toBe("24");
  });

  it("persists trackers and pending events, and records pending edits and deletions", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const tracker = await store.addTracker({ type: "timestamp", label: "Medication" });
    const event = await store.trackNow(tracker.id);

    expect(store.state.value?.events[0]).toMatchObject({
      event: { id: event.id, trackerId: tracker.id },
      status: "pending",
    });
    expect(storage.state?.events).toEqual(store.state.value?.events);

    await store.editEvent(event.id, {
      type: "timestamp",
      timestamp: "2026-12-01T08:00:00.000Z",
    });
    await store.deleteEvent(event.id);

    expect(store.state.value?.events).toEqual([]);
    expect(store.state.value?.activity.map((entry) => entry.action)).toEqual([
      "deleted",
      "edited",
    ]);
    expect(storage.state?.activity).toEqual(store.state.value?.activity);
  });

  it("preserves concurrent updates from separate store instances", async () => {
    const storage = new MemoryStorage();
    const initialStore = new LocalDatabaseStore(storage);
    await initialStore.initialize();
    const tracker = await initialStore.addTracker({
      type: "timestamp",
      label: "Medication",
    });

    const firstStore = new LocalDatabaseStore(storage);
    const secondStore = new LocalDatabaseStore(storage);
    await Promise.all([firstStore.initialize(), secondStore.initialize()]);

    await Promise.all([
      firstStore.trackNow(tracker.id),
      secondStore.trackNow(tracker.id),
    ]);

    expect(storage.state?.events).toHaveLength(2);
  });

  it("imports trackers and events atomically as pending local data", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const importedTracker = {
      id: "imported-tracker",
      label: "Medication",
      type: "timestamp" as const,
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const importedEvent = createTimestampEvent(
      importedTracker.id,
      "2026-12-01T08:00:00.000Z",
    );

    await expect(
      store.importData([importedTracker], [importedEvent]),
    ).resolves.toEqual({ trackersAdded: 1, eventsAdded: 1 });
    expect(store.state.value?.trackers).toContainEqual(importedTracker);
    expect(store.state.value?.events).toEqual([
      { event: importedEvent, status: "pending" },
    ]);
    expect(storage.state?.events).toEqual(store.state.value?.events);

    const before = structuredClone(store.state.value);
    const conflictingTracker = {
      ...importedTracker,
      label: "Different metadata",
    };
    await expect(
      store.importData([conflictingTracker], []),
    ).rejects.toThrow(/conflicts with local metadata/i);
    expect(store.state.value).toEqual(before);

    const secondTracker = {
      ...importedTracker,
      id: "imported-tracker-2",
    };
    await expect(
      store.importData([secondTracker], [importedEvent]),
    ).rejects.toThrow(/already exists/i);
    expect(store.state.value).toEqual(before);
  });

  it("restores running and paused timer sessions from persisted local state", async () => {
    const storage = new MemoryStorage();
    const firstStore = new LocalDatabaseStore(storage);
    await firstStore.initialize();
    const tracker = await firstStore.addTracker({ type: "timerange", label: "Exercise" });
    await firstStore.startTimer(tracker.id, "2026-12-01T08:00:00Z");

    const reopenedStore = new LocalDatabaseStore(storage);
    await reopenedStore.initialize();
    expect(reopenedStore.state.value?.timerSessions[0].activeSegmentStart).toBe(
      "2026-12-01T08:00:00.000Z",
    );

    await reopenedStore.pauseTimer(tracker.id, "2026-12-01T08:30:00Z");
    const pausedStore = new LocalDatabaseStore(storage);
    await pausedStore.initialize();
    expect(pausedStore.state.value?.timerSessions[0].activeSegmentStart).toBeUndefined();
    await pausedStore.resumeTimer(tracker.id, "2026-12-01T08:40:00Z");
    const event = await pausedStore.stopTimer(tracker.id, "2026-12-01T09:00:00Z");

    expect(event.type).toBe("timerange");
    expect(pausedStore.state.value?.timerSessions).toEqual([]);
    expect(pausedStore.state.value?.events[0].status).toBe("pending");
  });

  it("protects committed events and leaves state unchanged when persistence fails", async () => {
    const storage = new MemoryStorage();
    const initial = createEmptyLocalDatabaseState("UTC");
    const tracker = {
      id: "tracker-1",
      label: "Medication",
      type: "timestamp" as const,
      createdAt: "2026-12-01T00:00:00Z",
    };
    const event = createTimestampEvent(tracker.id, "2026-12-01T07:00:00Z");
    initial.trackers.push(tracker);
    initial.events.push({ event, status: "committed" });
    storage.state = initial;

    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    await expect(store.deleteEvent(event.id)).rejects.toThrow(/immutable/i);

    storage.state = createEmptyLocalDatabaseState("UTC");
    await store.initialize();
    storage.failUpdate = true;
    await expect(store.addTracker({ type: "timestamp", label: "Sleep" })).rejects.toThrow(
      /storage write failed/,
    );
    expect(store.state.value?.trackers).toEqual([]);
  });

  it("merges remote history without losing pending events or overwriting collisions", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const tracker = await store.addTracker({
      type: "timestamp",
      label: "Medication",
    });
    const originalEvent = await store.trackNow(tracker.id);
    if (originalEvent.type !== "timestamp") {
      throw new Error("Expected timestamp event.");
    }
    await store.editEvent(originalEvent.id, {
      type: "timestamp",
      timestamp: "2026-12-01T07:30:00.000Z",
    });
    const localEvent = store.state.value!.events[0].event;
    if (localEvent.type !== "timestamp") {
      throw new Error("Expected timestamp event.");
    }
    const conflictingRemoteEvent = {
      ...localEvent,
      timestamp: "2026-12-01T08:00:00.000Z",
    };

    await store.mergeRemoteSnapshot(
      createDatabaseSnapshot("UTC", [tracker], [conflictingRemoteEvent]),
    );

    const records = store.state.value?.events ?? [];
    expect(records).toHaveLength(2);
    expect(records).toContainEqual({
      event: conflictingRemoteEvent,
      status: "committed",
    });
    const preservedLocalRecord = records.find(
      (record) =>
        record.event.type === "timestamp" &&
        record.event.timestamp === localEvent.timestamp,
    );
    expect(preservedLocalRecord?.status).toBe("pending");
    expect(preservedLocalRecord?.event.id).not.toBe(localEvent.id);
    expect(preservedLocalRecord?.event.revision).toBe(1);
    expect(storage.state?.events).toEqual(records);
  });

  it("deduplicates identical local pending events as committed remote events", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const tracker = await store.addTracker({
      type: "timestamp",
      label: "Medication",
    });
    const event = await store.trackNow(tracker.id);

    await store.mergeRemoteSnapshot(
      createDatabaseSnapshot("UTC", [tracker], [event]),
    );

    expect(store.state.value?.events).toEqual([
      { event, status: "committed" },
    ]);
  });

  it("does not mark locally edited data committed from an older commit snapshot", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const tracker = await store.addTracker({
      type: "timestamp",
      label: "Medication",
    });
    const includedEvent = await store.trackNow(tracker.id);
    const committedSnapshot = [includedEvent];
    await store.editEvent(includedEvent.id, {
      type: "timestamp",
      timestamp: "2026-12-01T08:00:00.000Z",
    });

    await store.markEventsCommitted(committedSnapshot);

    expect(store.state.value?.events[0]).toMatchObject({ status: "pending" });
  });

  it("reports deleted-event resurrection instead of silently restoring remote data", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const tracker = await store.addTracker({
      type: "timestamp",
      label: "Medication",
    });
    const event = await store.trackNow(tracker.id);
    await store.deleteEvent(event.id);

    await expect(
      store.mergeRemoteSnapshot(createDatabaseSnapshot("UTC", [tracker], [event])),
    ).rejects.toThrow(/deleted locally but exists remotely/i);
    expect(store.state.value?.events).toEqual([]);
    const activity = store.state.value?.activity ?? [];
    expect(activity[activity.length - 1]).toMatchObject({
      action: "deleted",
      event: { id: event.id },
    });
  });

  it("reports a missing committed event without changing the local snapshot", async () => {
    const storage = new MemoryStorage();
    const store = new LocalDatabaseStore(storage);
    await store.initialize();
    const tracker = await store.addTracker({
      type: "timestamp",
      label: "Medication",
    });
    const event = createTimestampEvent(tracker.id, "2026-12-01T07:00:00Z");
    await store.addEvent(event);
    await store.markEventsCommitted([event]);
    const before = structuredClone(store.state.value);

    await expect(
      store.mergeRemoteSnapshot(createDatabaseSnapshot("UTC", [tracker], [])),
    ).rejects.toThrow(/committed event .* is missing remotely/i);
    expect(store.state.value).toEqual(before);
  });
});
