import { ref, type Ref } from "vue";
import { createDataExport } from "../services/dataTransfer";
import {
  GitHubRepository,
  type RemoteDatabaseRead,
} from "../services/githubRepository";
import type { EncryptionContext } from "../services/encryption";
import type { LocalDatabaseStore } from "../stores/localDatabaseStore";
import type { Event } from "../types/event";
import type { GitHubDatabaseConfiguration } from "../types/github";
import type { Tracker } from "../types/tracker";
import { downloadTextFile } from "../utils/download";
import { getErrorMessage } from "../utils/errors";

export interface DataTransferOptions {
  store: Ref<LocalDatabaseStore>;
  notice: Ref<string>;
  activeDatabaseConfiguration: Ref<GitHubDatabaseConfiguration | undefined>;
  activeToken: Ref<string>;
  activeEncryptionContext: Ref<EncryptionContext | null>;
  saveRemoteBaseline: (
    database: GitHubDatabaseConfiguration,
    remote: Pick<
      RemoteDatabaseRead,
      "commitSha" | "trackerFileIds" | "snapshot"
    >,
  ) => void;
}

export function useDataTransfer({
  store,
  notice,
  activeDatabaseConfiguration,
  activeToken,
  activeEncryptionContext,
  saveRemoteBaseline,
}: DataTransferOptions) {
  const importDialogOpen = ref(false);
  const importError = ref("");
  const importSaving = ref(false);
  const exportBusy = ref(false);
  const exportError = ref("");

  async function exportData(): Promise<void> {
    exportError.value = "";
    if (
      !window.confirm(
        "This JSON export is unencrypted and contains sensitive personal data. Store it securely. Continue?",
      )
    ) {
      return;
    }

    exportBusy.value = true;
    try {
      await store.value.flush();
      const database = activeDatabaseConfiguration.value;
      let remoteStatus:
        | "available"
        | "unavailable"
        | "not-configured"
        | "omitted" = "not-configured";
      let remoteDetail: string | undefined;
      let remoteSnapshot: RemoteDatabaseRead["snapshot"] | undefined;

      if (
        database &&
        !window.confirm(
          "Try to include the latest GitHub data? Choose No to export the local working copy only.",
        )
      ) {
        remoteStatus = "omitted";
        remoteDetail = "Remote data was omitted at your request.";
      } else if (
        database &&
        (!activeToken.value || !activeEncryptionContext.value)
      ) {
        remoteStatus = "unavailable";
        remoteDetail = "The remote database is not unlocked on this device.";
      } else if (database) {
        const token = activeToken.value;
        const context = activeEncryptionContext.value;
        let remote: RemoteDatabaseRead | null = null;
        try {
          remote = await new GitHubRepository(
            database,
            token,
          ).readDatabaseWithContext(context!);
          if (!remote) {
            throw new Error("The configured GitHub repository is empty.");
          }
        } catch (error) {
          remoteStatus = "unavailable";
          remoteDetail = `Could not read the latest remote data: ${getErrorMessage(error)}`;
        }
        if (remoteStatus !== "unavailable" && remote) {
          remoteSnapshot = remote.snapshot;
          remoteStatus = "available";
          saveRemoteBaseline(database, remote);
        }
      }

      const currentDatabase = activeDatabaseConfiguration.value;
      const exportDocument = createDataExport(store.value.state.value!, {
        remoteStatus,
        remoteSnapshot,
        remoteDetail,
        lastSuccessfulSyncAt:
          currentDatabase?.lastSyncedAt ?? currentDatabase?.lastCommitAt,
      });
      const timestamp = new Date().toISOString().slice(0, 10);
      downloadTextFile(
        `daymark-export-${timestamp}.json`,
        JSON.stringify(exportDocument, null, 2),
        "application/json;charset=utf-8",
      );
      notice.value =
        remoteStatus === "available"
          ? "Plaintext JSON export downloaded with the latest remote data."
          : remoteStatus === "omitted"
            ? "Local-only JSON export downloaded as requested."
            : "Local JSON export downloaded; remote data was not available.";
    } catch (error) {
      exportError.value = getErrorMessage(error);
    } finally {
      exportBusy.value = false;
    }
  }

  async function applyImportedData(
    trackers: Tracker[],
    events: Event[],
  ): Promise<void> {
    if (importSaving.value) {
      return;
    }
    importError.value = "";
    importSaving.value = true;
    try {
      const result = await store.value.importData(trackers, events);
      importDialogOpen.value = false;
      notice.value = `Imported ${result.eventsAdded} events and ${result.trackersAdded} trackers as pending local data.`;
    } catch (error) {
      importError.value = getErrorMessage(error);
    } finally {
      importSaving.value = false;
    }
  }

  return {
    importDialogOpen,
    importError,
    importSaving,
    exportBusy,
    exportError,
    exportData,
    applyImportedData,
  };
}
