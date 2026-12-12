import type { Event } from "../types/event";
import type { DatabaseSnapshot } from "../types/database";
import type {
  LocalDatabaseState,
  LocalEventStatus,
} from "../types/localDatabase";
import type { Tracker } from "../types/tracker";
import { getEventCalendarDate } from "./database";
import { sameTrackerMetadata } from "./trackers";
import { validateEvent, validateTimeZone, validateTracker } from "./validation";
import { assertUtcTimestamp, toUtcIsoString } from "../utils/dates";

export type ExportRemoteStatus =
  | "available"
  | "unavailable"
  | "not-configured"
  | "omitted";

export type ExportedEvent = Event & {
  trackerLabel: string;
  syncStatus: LocalEventStatus;
};

export type ExportedTracker = Tracker & {
  events: ExportedEvent[];
};

export interface DataExportDocument {
  format: "daymark-export";
  formatVersion: 1;
  exportedAt: string;
  timezone: string;
  remoteStatus: ExportRemoteStatus;
  complete: boolean;
  lastSuccessfulSyncAt?: string;
  remoteDetail?: string;
  trackers: ExportedTracker[];
}

export interface JsonImportTracker {
  tracker: Tracker;
  row: number;
}

export interface JsonImportEvent {
  event: Event;
  trackerLabel: string;
  syncStatus: LocalEventStatus;
  row: number;
}

export interface JsonImportDraft {
  trackers: JsonImportTracker[];
  events: JsonImportEvent[];
  issues: string[];
}

export interface PlainTextEventDraft {
  row: number;
  label: string;
  type?: Event["type"];
  timestamp?: string;
  value?: number;
  start?: string;
  end?: string;
  issue?: string;
}

export function createDataExport(
  localState: LocalDatabaseState,
  options: {
    remoteStatus: ExportRemoteStatus;
    lastSuccessfulSyncAt?: string;
    remoteDetail?: string;
    remoteSnapshot?: DatabaseSnapshot;
    exportedAt?: string;
  },
): DataExportDocument {
  validateTimeZone(localState.timezone);
  if (
    (options.remoteStatus === "available") !== Boolean(options.remoteSnapshot)
  ) {
    throw new TypeError("Remote export data must match its availability status.");
  }
  if (options.lastSuccessfulSyncAt) {
    assertUtcTimestamp(options.lastSuccessfulSyncAt, "Last successful synchronization time");
  }
  const trackers = new Map(localState.trackers.map((tracker) => [tracker.id, tracker]));
  const events = new Map(
    localState.events.map(({ event, status }) => [
      event.id,
      { event, syncStatus: status },
    ]),
  );

  if (options.remoteSnapshot) {
    const remoteTrackers = new Map(
      options.remoteSnapshot.trackers.map((tracker) => [tracker.id, tracker]),
    );
    for (const localTracker of localState.trackers) {
      const remoteTracker = remoteTrackers.get(localTracker.id);
      if (remoteTracker && !sameTrackerMetadata(localTracker, remoteTracker)) {
        throw new Error(
          `Tracker ${localTracker.id} has conflicting local and remote metadata. Export local data only or resolve the conflict first.`,
        );
      }
    }
    for (const tracker of options.remoteSnapshot.trackers) {
      if (!trackers.has(tracker.id)) {
        trackers.set(tracker.id, tracker);
      }
    }

    const remoteEvents = new Map(
      options.remoteSnapshot.events.map((event) => [event.id, event]),
    );
    for (const [eventId, record] of events) {
      const remoteEvent = remoteEvents.get(eventId);
      if (record.syncStatus === "committed" && !remoteEvent) {
        throw new Error(
          `Committed event ${eventId} is missing remotely. Export local data only or resolve the conflict first.`,
        );
      }
      if (remoteEvent && !sameEvent(record.event, remoteEvent)) {
        throw new Error(
          `Event ${eventId} has conflicting local and remote contents. Export local data only or resolve the conflict first.`,
        );
      }
      if (remoteEvent) {
        record.syncStatus = "committed";
      }
    }
    for (const remoteEvent of options.remoteSnapshot.events) {
      if (!events.has(remoteEvent.id)) {
        events.set(remoteEvent.id, { event: remoteEvent, syncStatus: "committed" });
      }
    }
  }

  const eventsByTracker = new Map<
    string,
    Array<{
      event: Event;
      syncStatus: LocalEventStatus;
      calendarDate: string;
    }>
  >();
  for (const { event, syncStatus } of events.values()) {
    const trackerEvents = eventsByTracker.get(event.trackerId) ?? [];
    trackerEvents.push({
      event,
      syncStatus,
      calendarDate: getEventCalendarDate(event, localState.timezone),
    });
    eventsByTracker.set(event.trackerId, trackerEvents);
  }

  const trackersWithEvents = Array.from(trackers.values())
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((tracker) => ({
      ...tracker,
      events: (eventsByTracker.get(tracker.id) ?? [])
        .sort((left, right) =>
          left.calendarDate.localeCompare(right.calendarDate),
        )
        .map(({ event, syncStatus }) => ({
          ...event,
          trackerLabel: tracker.label,
          syncStatus,
        })),
    })) as ExportedTracker[];

  const document: DataExportDocument = {
    format: "daymark-export",
    formatVersion: 1,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    timezone: localState.timezone,
    remoteStatus: options.remoteStatus,
    complete:
      options.remoteStatus !== "unavailable" && options.remoteStatus !== "omitted",
    ...(options.lastSuccessfulSyncAt
      ? { lastSuccessfulSyncAt: options.lastSuccessfulSyncAt }
      : {}),
    ...(options.remoteDetail ? { remoteDetail: options.remoteDetail } : {}),
    trackers: trackersWithEvents,
  };
  assertUtcTimestamp(document.exportedAt, "Export time");
  return document;
}

export function parseJsonImport(serialized: string): JsonImportDraft {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch (error) {
    throw new TypeError("Import file is not valid JSON.", { cause: error });
  }
  if (!isRecord(value) || value.format !== "daymark-export" || value.formatVersion !== 1) {
    throw new TypeError("Unsupported or invalid Daymark export format version.");
  }
  assertUtcTimestamp(value.exportedAt, "Export time");
  validateTimeZone(value.timezone);
  if (
    value.remoteStatus !== "available" &&
    value.remoteStatus !== "unavailable" &&
    value.remoteStatus !== "not-configured" &&
    value.remoteStatus !== "omitted"
  ) {
    throw new TypeError("Export remote status is invalid.");
  }
  const expectedComplete =
    value.remoteStatus !== "unavailable" && value.remoteStatus !== "omitted";
  if (value.complete !== expectedComplete) {
    throw new TypeError("Export completeness flag does not match its remote status.");
  }
  if (value.remoteDetail !== undefined && typeof value.remoteDetail !== "string") {
    throw new TypeError("Export remote detail must be text.");
  }
  if (value.lastSuccessfulSyncAt !== undefined) {
    assertUtcTimestamp(value.lastSuccessfulSyncAt, "Last successful synchronization time");
  }
  if (!Array.isArray(value.trackers)) {
    throw new TypeError("Export trackers must be an array.");
  }

  const draft: JsonImportDraft = { trackers: [], events: [], issues: [] };
  const trackerIds = new Set<string>();
  const importedTrackerTypes = new Map<string, Tracker["type"]>();
  for (const [index, rawTracker] of value.trackers.entries()) {
    const row = index + 1;
    if (!isRecord(rawTracker) || !Array.isArray(rawTracker.events)) {
      draft.issues.push(`Tracker ${row}: tracker entry or events list is invalid.`);
      continue;
    }
    const { events, ...trackerCandidate } = rawTracker;
    try {
      validateTracker(trackerCandidate);
      const tracker = trackerCandidate as Tracker;
      if (trackerIds.has(tracker.id)) {
        throw new TypeError(`Duplicate tracker ID ${tracker.id} in import.`);
      }
      trackerIds.add(tracker.id);
      importedTrackerTypes.set(tracker.id, tracker.type);
      draft.trackers.push({ tracker, row });

      for (const [eventIndex, rawEvent] of events.entries()) {
        const eventRow = eventIndex + 1;
        if (!isRecord(rawEvent)) {
          draft.issues.push(`Tracker ${tracker.label}, event ${eventRow}: event is invalid.`);
          continue;
        }
        const { trackerLabel, syncStatus, ...eventCandidate } = rawEvent;
        try {
          if (typeof trackerLabel !== "string" || trackerLabel !== tracker.label) {
            throw new TypeError("Event tracker label does not match its tracker.");
          }
          if (syncStatus !== "pending" && syncStatus !== "committed") {
            throw new TypeError("Event sync status must be pending or committed.");
          }
          validateEvent(eventCandidate);
          const event = eventCandidate as Event;
          if (event.trackerId !== tracker.id || event.type !== tracker.type) {
            throw new TypeError("Event does not match its tracker.");
          }
          draft.events.push({ event, trackerLabel, syncStatus, row: eventRow });
        } catch (error) {
          draft.issues.push(
            `Tracker ${tracker.label}, event ${eventRow}: ${errorMessage(error)}`,
          );
        }
      }
    } catch (error) {
      draft.issues.push(`Tracker ${row}: ${errorMessage(error)}`);
    }
  }

  for (const item of draft.events) {
    if (!importedTrackerTypes.has(item.event.trackerId)) {
      draft.issues.push(`Event ${item.event.id}: referenced tracker is missing from the export.`);
    }
  }
  return draft;
}

const TIMESTAMP_PATTERN =
  "\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d{1,3})?)?(?:Z|[+-]\\d{2}:\\d{2})";
const NUMERIC_LINE_PATTERN = new RegExp(
  `^(.+?)\\s+([-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+))\\s+at\\s+(${TIMESTAMP_PATTERN})$`,
);
const TIMERANGE_LINE_PATTERN = new RegExp(
  `^(.+?)\\s+(${TIMESTAMP_PATTERN})\\s+-\\s+(${TIMESTAMP_PATTERN})$`,
);
const TIMESTAMP_LINE_PATTERN = new RegExp(`^(.+?)\\s+(${TIMESTAMP_PATTERN})$`);

export function parsePlainTextImport(text: string): PlainTextEventDraft[] {
  const rows: PlainTextEventDraft[] = [];

  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const row = index + 1;
    let match = NUMERIC_LINE_PATTERN.exec(trimmed);
    if (match) {
      try {
        const label = requirePlainLabel(match[1]);
        const value = Number(match[2]);
        if (!Number.isFinite(value)) {
          throw new TypeError("Numeric value must be finite.");
        }
        rows.push({
          row,
          label,
          type: "numeric",
          value,
          timestamp: normalizeImportTimestamp(match[3]),
        });
      } catch (error) {
        rows.push({ row, label: match[1].trim(), issue: errorMessage(error) });
      }
      continue;
    }

    match = TIMERANGE_LINE_PATTERN.exec(trimmed);
    if (match) {
      try {
        const label = requirePlainLabel(match[1]);
        const start = normalizeImportTimestamp(match[2]);
        const end = normalizeImportTimestamp(match[3]);
        if (Date.parse(start) >= Date.parse(end)) {
          throw new TypeError("Timerange end must be after its start.");
        }
        rows.push({
          row,
          label,
          type: "timerange",
          start,
          end,
        });
      } catch (error) {
        rows.push({ row, label: match[1].trim(), issue: errorMessage(error) });
      }
      continue;
    }

    match = TIMESTAMP_LINE_PATTERN.exec(trimmed);
    if (match) {
      try {
        const label = requirePlainLabel(match[1]);
        rows.push({
          row,
          label,
          type: "timestamp",
          timestamp: normalizeImportTimestamp(match[2]),
        });
      } catch (error) {
        rows.push({ row, label: match[1].trim(), issue: errorMessage(error) });
      }
      continue;
    }
    rows.push({
      row,
      label: "",
      issue: "Expected a timestamp, timerange, or numeric event in the documented format.",
    });
  }
  return rows;
}

export function sameEvent(left: Event, right: Event): boolean {
  if (
    left.id !== right.id ||
    left.trackerId !== right.trackerId ||
    left.revision !== right.revision ||
    left.type !== right.type
  ) {
    return false;
  }
  if (left.type === "timestamp" && right.type === "timestamp") {
    return left.timestamp === right.timestamp;
  }
  if (left.type === "numeric" && right.type === "numeric") {
    return left.timestamp === right.timestamp && left.value === right.value;
  }
  return (
    left.type === "timerange" &&
    right.type === "timerange" &&
    left.segments.length === right.segments.length &&
    left.segments.every(
      (segment, index) =>
        segment.start === right.segments[index].start &&
        segment.end === right.segments[index].end,
    )
  );
}

function normalizeImportTimestamp(value: string): string {
  const normalized = value.replace(
    /(T\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/,
    "$1:00$2",
  );
  return toUtcIsoString(normalized);
}

function requirePlainLabel(value: string): string {
  const label = value.trim();
  if (!label) {
    throw new TypeError("Event name cannot be empty.");
  }
  return label;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Invalid record.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
