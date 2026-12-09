import type {
  GitHubConfigurationState,
  GitHubDatabaseConfiguration,
} from "../types/github";

const STORAGE_KEY = "personal-data-tracker.github-databases.v1";
const LOCAL_DATABASE_ID = "local-database";

export interface GitHubConfigurationStorage {
  load(): GitHubConfigurationState;
  save(state: GitHubConfigurationState): void;
}

export class LocalStorageGitHubConfigurationStorage
  implements GitHubConfigurationStorage
{
  constructor(private readonly storageProvider: () => Storage = () => globalThis.localStorage) {}

  load(): GitHubConfigurationState {
    const stored = this.storageProvider().getItem(STORAGE_KEY);
    if (stored === null) {
      return { version: 1, activeDatabaseId: LOCAL_DATABASE_ID, databases: [] };
    }

    let value: unknown;
    try {
      value = JSON.parse(stored);
    } catch (error) {
      throw new Error("GitHub database configuration is corrupt.", { cause: error });
    }
    validateConfigurationState(value);
    return value;
  }

  save(state: GitHubConfigurationState): void {
    validateConfigurationState(state);
    this.storageProvider().setItem(STORAGE_KEY, JSON.stringify(state));
  }
}

function validateConfigurationState(value: unknown): asserts value is GitHubConfigurationState {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.activeDatabaseId !== "string" ||
    !Array.isArray(value.databases)
  ) {
    throw new TypeError("GitHub database configuration is invalid.");
  }

  const ids = new Set<string>();
  for (const entry of value.databases) {
    if (!isRecord(entry) || !isValidConfiguration(entry)) {
      throw new TypeError("GitHub database configuration contains an invalid entry.");
    }
    if (ids.has(entry.id) || entry.id === LOCAL_DATABASE_ID) {
      throw new TypeError("GitHub database configuration contains a duplicate ID.");
    }
    ids.add(entry.id);
  }

  if (
    value.activeDatabaseId !== LOCAL_DATABASE_ID &&
    !ids.has(value.activeDatabaseId)
  ) {
    throw new TypeError("The active GitHub database is not configured.");
  }
}

function isValidConfiguration(
  value: Record<string, unknown>,
): value is Record<string, unknown> & GitHubDatabaseConfiguration {
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    typeof value.owner === "string" &&
    typeof value.repository === "string" &&
    typeof value.url === "string" &&
    (!("token" in value) || typeof value.token === "string") &&
    (!("configuredAt" in value) || typeof value.configuredAt === "string") &&
    (!("committedTimezone" in value) || typeof value.committedTimezone === "string") &&
    (!("lastRemoteSha" in value) || typeof value.lastRemoteSha === "string") &&
    (!("lastCommitAt" in value) || typeof value.lastCommitAt === "string") &&
    (!("lastSyncedAt" in value) || typeof value.lastSyncedAt === "string") &&
    isStringRecord(value.trackerFileIds) &&
    Array.isArray(value.committedTrackerIds) &&
    value.committedTrackerIds.every((id) => typeof id === "string")
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
