import { describe, expect, it } from "vitest";
import { createDatabaseSnapshot, deserializeDatabase, serializeDatabase } from "../src/services/database";
import {
  createNumericEvent,
  createTimestampEvent,
  deletePendingEvent,
  editPendingEvent,
} from "../src/services/events";
import { startTimerSession, pauseTimerSession, resumeTimerSession, stopTimerSession } from "../src/services/timerSession";
import { createTracker } from "../src/services/trackers";

describe("core data model", () => {
  it("creates stable tracker and event IDs and retains numeric metadata", () => {
    const tracker = createTracker(
      { type: "numeric", label: " Weight ", aggregation: "latest", unit: "kg" },
      "2026-12-01T00:00:00Z",
    );
    const event = createNumericEvent(tracker.id, -72.4, "2026-12-01T07:00:00Z");

    expect(tracker.label).toBe("Weight");
    expect(tracker.id).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
    expect(event.id).toMatch(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
    expect(tracker).toMatchObject({ aggregation: "latest", unit: "kg" });
    expect(event.value).toBe(-72.4);
  });

  it("revises only changed pending events and rejects committed edits and deletes", () => {
    const event = createTimestampEvent("medication", "2026-12-01T07:00:00Z");
    const unchanged = editPendingEvent(event, { timestamp: event.timestamp }, "pending");
    const changed = editPendingEvent(
      event,
      { timestamp: "2026-12-01T08:00:00Z" },
      "pending",
    );

    expect(unchanged).toBe(event);
    expect(changed).toMatchObject({ id: event.id, revision: 2 });
    expect(deletePendingEvent([event, changed], event.id, "pending")).toEqual([changed]);
    expect(() => editPendingEvent(event, {}, "committed")).toThrow(/immutable/i);
    expect(() => deletePendingEvent([event], event.id, "committed")).toThrow(/immutable/i);
  });

  it("keeps timer pauses out of active segments", () => {
    const started = startTimerSession("exercise", "2026-12-01T08:00:00Z");
    const paused = pauseTimerSession(started, "2026-12-01T08:30:00Z");
    const resumed = resumeTimerSession(paused, "2026-12-01T08:40:00Z");
    const completed = stopTimerSession(resumed, "2026-12-01T09:00:00Z");

    expect(completed.segments).toEqual([
      { start: "2026-12-01T08:00:00.000Z", end: "2026-12-01T08:30:00.000Z" },
      { start: "2026-12-01T08:40:00.000Z", end: "2026-12-01T09:00:00.000Z" },
    ]);
  });

  it("serializes deterministically and validates references when deserializing", () => {
    const tracker = createTracker(
      { type: "timestamp", label: "Medication" },
      "2026-12-01T00:00:00Z",
    );
    const late = createTimestampEvent(tracker.id, "2026-12-02T07:00:00Z");
    const early = createTimestampEvent(tracker.id, "2026-12-01T07:00:00Z");
    const snapshot = createDatabaseSnapshot("Europe/Berlin", [tracker], [late, early]);
    const serialized = serializeDatabase(snapshot);

    expect(serialized).toBe(serializeDatabase(snapshot));
    expect(deserializeDatabase(serialized)).toEqual(snapshot);
    expect(deserializeDatabase(serialized).events.map((event) => event.id)).toEqual([
      early.id,
      late.id,
    ]);

    const invalid = JSON.parse(serialized) as { events: Array<{ trackerId: string }> };
    invalid.events[0].trackerId = "missing";
    expect(() => deserializeDatabase(JSON.stringify(invalid))).toThrow(/unknown tracker/i);
  });
});
