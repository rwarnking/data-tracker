import { describe, expect, it } from "vitest";
import {
  LocalStorageGitHubConfigurationStorage,
  type GitHubConfigurationStorage,
} from "../src/services/githubConfigurationStorage";
import type { GitHubConfigurationState } from "../src/types/github";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe("GitHub configuration storage", () => {
  it("loads an empty local configuration and round-trips opted-in tokens", () => {
    const memory = new MemoryStorage();
    const storage = new LocalStorageGitHubConfigurationStorage(() => memory);
    const initial = storage.load();
    expect(initial.activeDatabaseId).toBe("local-database");
    expect(initial.databases).toEqual([]);

    const configuration: GitHubConfigurationState = {
      version: 1,
      activeDatabaseId: "owner/private",
      databases: [
        {
          id: "owner/private",
          owner: "owner",
          repository: "private",
          url: "https://github.com/owner/private",
          name: "Private",
          token: "fine-grained-token",
          lastSyncedAt: "2026-12-09T15:00:00.000Z",
          trackerFileIds: {},
          committedTrackerIds: [],
        },
      ],
    };
    storage.save(configuration);
    expect(storage.load()).toEqual(configuration);
  });

  it("rejects a configuration whose active database is not configured", () => {
    const memory = new MemoryStorage();
    const storage: GitHubConfigurationStorage =
      new LocalStorageGitHubConfigurationStorage(() => memory);
    memory.setItem(
      "personal-data-tracker.github-databases.v1",
      JSON.stringify({
        version: 1,
        activeDatabaseId: "missing/repository",
        databases: [],
      }),
    );

    expect(() => storage.load()).toThrow(/active github database is not configured/i);
  });
});
