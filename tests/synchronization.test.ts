import { describe, expect, it } from "vitest";
import {
  createTimestampEvent,
} from "../src/services/events";
import { createDatabaseSnapshot } from "../src/services/database";
import { createEncryptionContext, type EncryptionContext } from "../src/services/encryption";
import {
  GitHubConflictError,
  type RemoteDatabaseCommit,
  type RemoteDatabaseRead,
} from "../src/services/githubRepository";
import {
  type LocalDatabaseState,
} from "../src/types/localDatabase";
import type { LocalDatabaseStorage } from "../src/services/localDatabaseStorage";
import { createTracker } from "../src/services/trackers";
import {
  createEmptyLocalDatabaseState,
  LocalDatabaseStore,
} from "../src/stores/localDatabaseStore";
import {
  synchronizeDatabase,
  type SynchronizationRepository,
} from "../src/services/synchronization";

class MemoryStorage implements LocalDatabaseStorage {
  state?: LocalDatabaseState;

  async load(): Promise<LocalDatabaseState | undefined> {
    return this.state ? structuredClone(this.state) : undefined;
  }

  async update<T>(
    mutate: (
      state: LocalDatabaseState | undefined,
    ) => { state: LocalDatabaseState; result: T },
  ): Promise<{ state: LocalDatabaseState; result: T }> {
    const updated = mutate(
      this.state ? structuredClone(this.state) : undefined,
    );
    this.state = structuredClone(updated.state);
    return { state: structuredClone(updated.state), result: updated.result };
  }
}

class MemoryRepository implements SynchronizationRepository {
  reads = 0;
  commits: Array<{ expectedHead: string; snapshot: ReturnType<typeof createDatabaseSnapshot> }> = [];
  current: RemoteDatabaseRead;
  conflictOnce = false;
  alwaysConflict = false;

  constructor(
    snapshot: ReturnType<typeof createDatabaseSnapshot>,
    context: EncryptionContext,
  ) {
    this.current = {
      commitSha: "remote-1",
      snapshot,
      trackerFileIds: {},
      context,
    };
  }

  async readDatabaseWithContext(): Promise<RemoteDatabaseRead> {
    this.reads += 1;
    return {
      ...this.current,
      snapshot: createDatabaseSnapshot(
        this.current.snapshot.timezone,
        this.current.snapshot.trackers,
        this.current.snapshot.events,
      ),
    };
  }

  async commitDatabase(
    snapshot: ReturnType<typeof createDatabaseSnapshot>,
    _context: EncryptionContext,
    expectedHeadSha: string,
  ): Promise<RemoteDatabaseCommit> {
    this.commits.push({ expectedHead: expectedHeadSha, snapshot });
    if (this.alwaysConflict) {
      throw new GitHubConflictError();
    }
    if (this.conflictOnce) {
      this.conflictOnce = false;
      this.current = {
        ...this.current,
        commitSha: "remote-2",
        snapshot: createDatabaseSnapshot(
          this.current.snapshot.timezone,
          this.current.snapshot.trackers,
          [
            ...this.current.snapshot.events,
            createTimestampEvent(
              this.current.snapshot.trackers[0].id,
              "2026-12-02T08:00:00Z",
            ),
          ],
        ),
      };
      throw new GitHubConflictError();
    }
    if (expectedHeadSha !== this.current.commitSha) {
      throw new GitHubConflictError();
    }

    const commitSha = "remote-3";
    const trackerFileIds = Object.fromEntries(
      snapshot.trackers.map((tracker, index) => [tracker.id, `file-${index}`]),
    );
    this.current = {
      commitSha,
      snapshot,
      trackerFileIds,
      context: this.current.context,
    };
    return { commitSha, trackerFileIds };
  }
}

async function createLocalStore(): Promise<{
  store: LocalDatabaseStore;
  localEvent: ReturnType<typeof createTimestampEvent>;
  remoteTracker: ReturnType<typeof createTracker>;
  remoteEvent: ReturnType<typeof createTimestampEvent>;
}> {
  const storage = new MemoryStorage();
  const store = new LocalDatabaseStore(storage);
  const state = createEmptyLocalDatabaseState("UTC");
  const localTracker = createTracker(
    { type: "timestamp", label: "Local tracker" },
    "2026-12-01T00:00:00Z",
  );
  const localEvent = createTimestampEvent(localTracker.id, "2026-12-01T07:00:00Z");
  state.trackers.push(localTracker);
  state.events.push({ event: localEvent, status: "pending" });
  storage.state = state;
  await store.initialize();

  const remoteTracker = createTracker(
    { type: "timestamp", label: "Remote tracker" },
    "2026-12-01T00:00:00Z",
  );
  const remoteEvent = createTimestampEvent(remoteTracker.id, "2026-12-01T06:00:00Z");
  return { store, localEvent, remoteTracker, remoteEvent };
}

describe("database synchronization", () => {
  it("merges a newer remote version and retries a non-fast-forward commit", async () => {
    const context = await createEncryptionContext("passphrase for synchronization tests");
    const { store, localEvent, remoteTracker, remoteEvent } = await createLocalStore();
    const repository = new MemoryRepository(
      createDatabaseSnapshot("UTC", [remoteTracker], [remoteEvent]),
      context,
    );
    repository.conflictOnce = true;

    const result = await synchronizeDatabase({
      repository,
      store,
      context,
      committedTimezone: "UTC",
      commitMessage: "weekly update",
    });

    expect(result).toMatchObject({ status: "committed", commitSha: "remote-3" });
    expect(repository.reads).toBe(2);
    expect(repository.commits.map(({ expectedHead }) => expectedHead)).toEqual([
      "remote-1",
      "remote-2",
    ]);
    expect(repository.commits[1].snapshot.events.map((event) => event.id)).toEqual(
      expect.arrayContaining([localEvent.id, remoteEvent.id]),
    );
    expect(store.state.value?.events.every((record) => record.status === "committed")).toBe(
      true,
    );
  });

  it("retains pending data when the retry also conflicts", async () => {
    const context = await createEncryptionContext("passphrase for synchronization tests");
    const { store, localEvent, remoteTracker, remoteEvent } = await createLocalStore();
    const repository = new MemoryRepository(
      createDatabaseSnapshot("UTC", [remoteTracker], [remoteEvent]),
      context,
    );
    repository.alwaysConflict = true;

    await expect(
      synchronizeDatabase({
        repository,
        store,
        context,
        committedTimezone: "UTC",
        commitMessage: "weekly update",
      }),
    ).rejects.toBeInstanceOf(GitHubConflictError);
    expect(store.state.value?.events).toContainEqual({
      event: localEvent,
      status: "pending",
    });
    expect(repository.commits).toHaveLength(2);
  });
});
