import { describe, expect, it } from "vitest";
import {
  createDataExport,
  parseJsonImport,
  parsePlainTextImport,
} from "../src/services/dataTransfer";
import type { LocalDatabaseState } from "../src/types/localDatabase";
import type { DatabaseSnapshot } from "../src/types/database";
import type { Event } from "../src/types/event";
import type { Tracker } from "../src/types/tracker";

const tracker: Tracker = {
  id: "tracker-1",
  label: "Medication",
  type: "timestamp",
  createdAt: "2026-12-01T00:00:00.000Z",
};

const localEvent: Event = {
  id: "local-event",
  trackerId: tracker.id,
  revision: 1,
  type: "timestamp",
  timestamp: "2026-12-01T08:00:00.000Z",
};

const remoteEvent: Event = {
  id: "remote-event",
  trackerId: tracker.id,
  revision: 1,
  type: "timestamp",
  timestamp: "2026-12-02T08:00:00.000Z",
};

function localState(): LocalDatabaseState {
  return {
    version: 1,
    timezone: "UTC",
    trackers: [tracker],
    events: [{ event: localEvent, status: "pending" }],
    timerSessions: [],
    activity: [],
  };
}

describe("data transfer", () => {
  it("exports local pending and remote committed events with completeness metadata", () => {
    const remote: DatabaseSnapshot = {
      version: 1,
      timezone: "UTC",
      trackers: [tracker],
      events: [remoteEvent],
    };
    const document = createDataExport(localState(), {
      remoteStatus: "available",
      remoteSnapshot: remote,
      lastSuccessfulSyncAt: "2026-12-03T08:00:00.000Z",
      exportedAt: "2026-12-04T08:00:00.000Z",
    });

    expect(document.complete).toBe(true);
    expect(document.trackers[0].events).toEqual([
      { ...localEvent, trackerLabel: "Medication", syncStatus: "pending" },
      { ...remoteEvent, trackerLabel: "Medication", syncStatus: "committed" },
    ]);
    expect(JSON.stringify(document)).not.toMatch(/token|passphrase|encryptionKey/i);
    expect(parseJsonImport(JSON.stringify(document)).issues).toEqual([]);
  });

  it("marks exports incomplete when remote data is unavailable", () => {
    const document = createDataExport(localState(), {
      remoteStatus: "unavailable",
      remoteDetail: "Network unavailable.",
    });

    expect(document.complete).toBe(false);
    expect(document.remoteDetail).toBe("Network unavailable.");
    expect(parseJsonImport(JSON.stringify(document)).issues).toEqual([]);
  });

  it("rejects conflicting local and remote event contents", () => {
    const conflicting = {
      ...localEvent,
      timestamp: "2026-12-01T09:00:00.000Z",
    };
    expect(() =>
      createDataExport(localState(), {
        remoteStatus: "available",
        remoteSnapshot: {
          version: 1,
          timezone: "UTC",
          trackers: [tracker],
          events: [conflicting],
        },
      }),
    ).toThrow(/conflicting local and remote contents/i);
  });

  it("reports unsupported JSON exports and malformed plain-text numeric rows", () => {
    expect(() => parseJsonImport('{"format":"daymark-export","formatVersion":2}'))
      .toThrow(/unsupported/i);

    const row = parsePlainTextImport(
      `Weight ${"9".repeat(400)} at 2026-12-01T08:00:00Z`,
    )[0];
    expect(row.issue).toMatch(/finite/i);
  });
});
