import { describe, expect, it } from "vitest";
import type { LocalDatabaseState } from "../src/types/localDatabase";
import type { LocalDatabaseStorage } from "../src/services/localDatabaseStorage";
import { LocalDatabaseStore, createEmptyLocalDatabaseState } from "../src/stores/localDatabaseStore";
import { createTimestampEvent } from "../src/services/events";

class MemoryStorage implements LocalDatabaseStorage {
  state?: LocalDatabaseState;
  failSave = false;

  async load(): Promise<LocalDatabaseState | undefined> {
    return this.state ? structuredClone(this.state) : undefined;
  }

  async save(state: LocalDatabaseState): Promise<void> {
    if (this.failSave) {
      throw new Error("storage write failed");
    }
    this.state = structuredClone(state);
  }
}

describe("local database store", () => {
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
    storage.failSave = true;
    await expect(store.addTracker({ type: "timestamp", label: "Sleep" })).rejects.toThrow(
      /storage write failed/,
    );
    expect(store.state.value?.trackers).toEqual([]);
  });
});
