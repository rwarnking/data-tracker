import type { DatabaseSnapshot } from "../types/database";
import { toDatabaseSnapshot } from "../types/localDatabase";
import type { LocalDatabaseStore } from "../stores/localDatabaseStore";
import type { EncryptionContext } from "./encryption";
import {
  GitHubConflictError,
  type RemoteDatabaseCommit,
  type RemoteDatabaseRead,
} from "./githubRepository";

export interface SynchronizationRepository {
  readDatabaseWithContext(
    context: EncryptionContext,
  ): Promise<RemoteDatabaseRead | null>;
  commitDatabase(
    snapshot: DatabaseSnapshot,
    context: EncryptionContext,
    expectedHeadSha: string,
    existingFileIds: Readonly<Record<string, string>>,
    message: string,
  ): Promise<RemoteDatabaseCommit>;
}

export interface SynchronizationResult {
  status: "committed" | "already-current";
  commitSha: string;
  trackerFileIds: Record<string, string>;
  snapshot: DatabaseSnapshot;
}

export interface SynchronizeDatabaseOptions {
  repository: SynchronizationRepository;
  store: LocalDatabaseStore;
  context: EncryptionContext;
  committedTimezone?: string;
  commitMessage: string;
}

export async function synchronizeDatabase({
  repository,
  store,
  context,
  committedTimezone,
  commitMessage,
}: SynchronizeDatabaseOptions): Promise<SynchronizationResult> {
  await store.flush();
  let remote = await repository.readDatabaseWithContext(context);
  if (!remote) {
    throw new Error("The configured GitHub repository is empty; no commit was made.");
  }

  const preserveLocalTimezone =
    committedTimezone !== undefined &&
    store.state.value?.timezone !== committedTimezone;
  await store.mergeRemoteSnapshot(remote.snapshot, preserveLocalTimezone);

  if (!hasUnpublishedChanges(store, remote.snapshot)) {
    return resultForRemote(remote);
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const snapshot = toDatabaseSnapshot(store.state.value!);
    try {
      const commit = await repository.commitDatabase(
        snapshot,
        context,
        remote.commitSha,
        remote.trackerFileIds,
        commitMessage,
      );
      await store.markEventsCommitted(snapshot.events);
      return {
        status: "committed",
        commitSha: commit.commitSha,
        trackerFileIds: commit.trackerFileIds,
        snapshot,
      };
    } catch (error) {
      if (!(error instanceof GitHubConflictError) || attempt > 0) {
        throw error;
      }

      const refreshed = await repository.readDatabaseWithContext(context);
      if (!refreshed) {
        throw error;
      }
      await store.mergeRemoteSnapshot(refreshed.snapshot, preserveLocalTimezone);
      remote = refreshed;

      if (!hasUnpublishedChanges(store, remote.snapshot)) {
        return resultForRemote(remote);
      }
    }
  }

  throw new Error("Synchronization ended without publishing or confirming the remote state.");
}

function hasUnpublishedChanges(
  store: LocalDatabaseStore,
  remoteSnapshot: DatabaseSnapshot,
): boolean {
  const local = store.state.value!;
  const remoteTrackerIds = new Set(remoteSnapshot.trackers.map((tracker) => tracker.id));
  return (
    local.events.some((record) => record.status === "pending") ||
    local.trackers.some((tracker) => !remoteTrackerIds.has(tracker.id)) ||
    local.timezone !== remoteSnapshot.timezone
  );
}

function resultForRemote(remote: RemoteDatabaseRead): SynchronizationResult {
  return {
    status: "already-current",
    commitSha: remote.commitSha,
    trackerFileIds: remote.trackerFileIds,
    snapshot: remote.snapshot,
  };
}
