import type { Event } from "../types/event";
import type { DatabaseSnapshot } from "../types/database";
import type { Tracker } from "../types/tracker";
import {
  decryptJsonWithContext,
  encryptJson,
  parseEncryptionEnvelope,
  createEncryptionContext,
  type EncryptionContext,
} from "./encryption";
import { createDatabaseSnapshot, deserializeDatabase, serializeDatabase } from "./database";
import { validateEvent, validateTimeZone, validateTracker } from "./validation";
import { createId } from "../utils/ids";

interface EncryptedTrackerMetadata {
  tracker: Tracker;
  fileId: string;
}

export interface EncryptedDatabaseIndex {
  version: 1;
  timezone: string;
  trackers: EncryptedTrackerMetadata[];
}

interface EncryptedTrackerData {
  version: 1;
  trackerId: string;
  events: Event[];
}

export interface EncryptedDatabaseBundle {
  metadata: string;
  trackerFiles: Record<string, string>;
}

export interface DecryptedDatabaseBundle {
  snapshot: DatabaseSnapshot;
  trackerFileIds: Record<string, string>;
}

export async function encryptDatabase(
  snapshot: DatabaseSnapshot,
  context: EncryptionContext,
  existingFileIds: Readonly<Record<string, string>> = {},
): Promise<EncryptedDatabaseBundle> {
  const validated = deserializeDatabase(serializeDatabase(snapshot));
  const trackers = [...validated.trackers].sort((left, right) =>
    compareStrings(left.id, right.id),
  );
  const usedFileIds = new Set<string>();
  const trackerFileIds: Record<string, string> = {};
  const trackerFiles: Record<string, string> = {};
  const metadataTrackers: EncryptedTrackerMetadata[] = [];
  const eventsByTracker = new Map<string, Event[]>();
  for (const event of validated.events) {
    const trackerEvents = eventsByTracker.get(event.trackerId) ?? [];
    trackerEvents.push(event);
    eventsByTracker.set(event.trackerId, trackerEvents);
  }

  for (const tracker of trackers) {
    const fileId = existingFileIds[tracker.id] ?? createId();
    assertOpaqueFileId(fileId);
    if (usedFileIds.has(fileId)) {
      throw new TypeError("Tracker file IDs must be unique.");
    }
    usedFileIds.add(fileId);
    trackerFileIds[tracker.id] = fileId;
    metadataTrackers.push({ tracker, fileId });

    const data: EncryptedTrackerData = {
      version: 1,
      trackerId: tracker.id,
      events: eventsByTracker.get(tracker.id) ?? [],
    };
    trackerFiles[`${fileId}.enc`] = await encryptJson(data, context);
  }

  const metadata: EncryptedDatabaseIndex = {
    version: 1,
    timezone: validated.timezone,
    trackers: metadataTrackers,
  };
  return {
    metadata: await encryptJson(metadata, context),
    trackerFiles,
  };
}

export async function decryptDatabase(
  metadataEnvelope: string,
  trackerFiles: Readonly<Record<string, string>>,
  passphrase: string,
): Promise<DecryptedDatabaseBundle> {
  const envelope = parseEncryptionEnvelope(metadataEnvelope);
  const context = await createEncryptionContext(passphrase, envelope.kdf.salt);
  return decryptDatabaseWithContext(metadataEnvelope, trackerFiles, context);
}

export async function decryptDatabaseWithContext(
  metadataEnvelope: string,
  trackerFiles: Readonly<Record<string, string>>,
  context: EncryptionContext,
): Promise<DecryptedDatabaseBundle> {
  const envelope = parseEncryptionEnvelope(metadataEnvelope);
  const metadata = await decryptDatabaseIndex(metadataEnvelope, context);
  const expectedFiles = new Set(metadata.trackers.map(({ fileId }) => `${fileId}.enc`));
  const actualFiles = Object.keys(trackerFiles);
  if (
    actualFiles.length !== expectedFiles.size ||
    actualFiles.some((fileName) => !expectedFiles.has(fileName))
  ) {
    throw new TypeError("Encrypted tracker files do not match the database metadata.");
  }

  const trackerFileIds: Record<string, string> = {};
  const events: Event[] = [];
  for (const entry of metadata.trackers) {
    const fileName = `${entry.fileId}.enc`;
    const serializedFile = trackerFiles[fileName];
    if (typeof serializedFile !== "string") {
      throw new TypeError(`Encrypted tracker file ${fileName} is missing.`);
    }
    const fileEnvelope = parseEncryptionEnvelope(serializedFile);
    if (fileEnvelope.kdf.salt !== envelope.kdf.salt) {
      throw new TypeError("Tracker file was encrypted with a different database key setup.");
    }
    const file = await decryptJsonWithContext<EncryptedTrackerData>(
      serializedFile,
      context,
    );
    if (
      !isRecord(file) ||
      file.version !== 1 ||
      file.trackerId !== entry.tracker.id ||
      !Array.isArray(file.events)
    ) {
      throw new TypeError(`Encrypted tracker file ${fileName} has invalid contents.`);
    }
    for (const event of file.events) {
      validateEvent(event);
      if (event.trackerId !== entry.tracker.id) {
        throw new TypeError(`Tracker file ${fileName} contains an unrelated event.`);
      }
      events.push(event);
    }
    trackerFileIds[entry.tracker.id] = entry.fileId;
  }

  return {
    snapshot: createDatabaseSnapshot(
      metadata.timezone,
      metadata.trackers.map(({ tracker }) => tracker),
      events,
    ),
    trackerFileIds,
  };
}

export async function decryptDatabaseIndex(
  metadataEnvelope: string,
  context: EncryptionContext,
): Promise<EncryptedDatabaseIndex> {
  const envelope = parseEncryptionEnvelope(metadataEnvelope);
  if (envelope.kdf.salt !== context.salt) {
    throw new TypeError("Encrypted object uses a different database key setup.");
  }
  const value = await decryptJsonWithContext<EncryptedDatabaseIndex>(
    metadataEnvelope,
    context,
  );
  validateMetadata(value);
  return value;
}

function validateMetadata(value: unknown): asserts value is EncryptedDatabaseIndex {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.trackers)) {
    throw new TypeError("Encrypted database metadata is invalid or unsupported.");
  }
  validateTimeZone(value.timezone);

  const trackerIds = new Set<string>();
  const fileIds = new Set<string>();
  for (const entry of value.trackers) {
    if (!isRecord(entry)) {
      throw new TypeError("Encrypted tracker mapping is invalid.");
    }
    validateTracker(entry.tracker);
    assertOpaqueFileId(entry.fileId);
    if (trackerIds.has(entry.tracker.id) || fileIds.has(entry.fileId)) {
      throw new TypeError("Encrypted metadata contains duplicate tracker or file IDs.");
    }
    trackerIds.add(entry.tracker.id);
    fileIds.add(entry.fileId);
  }
}

function assertOpaqueFileId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new TypeError("Encrypted tracker file IDs must be opaque UUIDs.");
  }
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
