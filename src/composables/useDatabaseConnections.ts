import {
  computed,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
  type Ref,
} from "vue";
import { IndexedDbLocalDatabaseStorage } from "../services/localDatabaseStorage";
import { LocalDatabaseStore } from "../stores/localDatabaseStore";
import { LocalStorageGitHubConfigurationStorage } from "../services/githubConfigurationStorage";
import {
  GitHubRepository,
  parseGitHubRepositoryUrl,
  type RemoteDatabaseRead,
} from "../services/githubRepository";
import { toDatabaseSnapshot } from "../types/localDatabase";
import { synchronizeDatabase } from "../services/synchronization";
import { WeeklyCommitScheduler } from "../services/weeklyCommit";
import {
  createEncryptionContext,
  type EncryptionContext,
} from "../services/encryption";
import type {
  GitHubConfigurationState,
  GitHubDatabaseConfiguration,
} from "../types/github";
import { getErrorMessage } from "../utils/errors";
import { useDatabaseEditor } from "./useDatabaseEditor";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface DatabaseConnectionOptions {
  appError: Ref<string>;
  notice: Ref<string>;
  loading: Ref<boolean>;
  settingsOpen: Ref<boolean>;
  timezoneInput: Ref<string>;
  closeSettings: () => void;
}

/**
 * Owns the active local store, the saved GitHub database configurations, and
 * the connect, switch, refresh and commit workflows built on top of them.
 */
export function useDatabaseConnections({
  appError,
  notice,
  loading,
  settingsOpen,
  timezoneInput,
  closeSettings,
}: DatabaseConnectionOptions) {
  const configurationStorage = new LocalStorageGitHubConfigurationStorage();
  const configuration = shallowRef<GitHubConfigurationState>({
    version: 1,
    activeDatabaseId: "local-database",
    databases: [],
  });
  const store = shallowRef(
    new LocalDatabaseStore(new IndexedDbLocalDatabaseStorage()),
  );
  const editor = useDatabaseEditor(configuration);
  const weeklyCommitScheduler = new WeeklyCommitScheduler();
  const state = computed(() => store.value.state.value);
  const connectionBusy = ref(false);
  const databaseSelectionError = ref("");
  const activeEncryptionContext = shallowRef<EncryptionContext | null>(null);
  const activeToken = ref("");
  const now = ref(Date.now());
  let weeklyDueTimer: number | undefined;

  const activeDatabaseConfiguration = computed(() =>
    configuration.value.databases.find(
      (database) => database.id === configuration.value.activeDatabaseId,
    ),
  );
  const pendingEventIds = computed(
    () =>
      state.value?.events
        .filter((record) => record.status === "pending")
        .map((record) => record.event.id) ?? [],
  );
  const pendingTrackerIds = computed(() => {
    const committed = new Set(
      activeDatabaseConfiguration.value?.committedTrackerIds ?? [],
    );
    return (state.value?.trackers ?? [])
      .filter((tracker) => !committed.has(tracker.id))
      .map((tracker) => tracker.id);
  });
  const hasPendingChanges = computed(
    () =>
      pendingEventIds.value.length > 0 ||
      pendingTrackerIds.value.length > 0 ||
      Boolean(
        activeDatabaseConfiguration.value?.committedTimezone &&
        state.value?.timezone !==
          activeDatabaseConfiguration.value.committedTimezone,
      ),
  );
  const weeklyCommitDue = computed(() => {
    const database = activeDatabaseConfiguration.value;
    const lastCommit = database?.lastCommitAt ?? database?.configuredAt;
    return Boolean(
      database &&
      hasPendingChanges.value &&
      lastCommit &&
      now.value - Date.parse(lastCommit) >= WEEK_MS,
    );
  });
  const remoteConnectionReady = computed(() =>
    Boolean(
      activeDatabaseConfiguration.value &&
      activeToken.value &&
      activeEncryptionContext.value,
    ),
  );

  watch([weeklyCommitDue, remoteConnectionReady, loading, connectionBusy], () =>
    maybeCommitWeekly(),
  );

  onMounted(async () => {
    try {
      configuration.value = configurationStorage.load();
      store.value = createStore(configuration.value.activeDatabaseId);
      await store.value.initialize();
      timezoneInput.value = state.value?.timezone ?? "UTC";
      const activeDatabase = activeDatabaseConfiguration.value;
      if (activeDatabase) {
        editor.connectionUrl.value = activeDatabase.url;
        editor.connectionToken.value = activeDatabase.token ?? "";
        activeToken.value = activeDatabase.token ?? "";
        editor.rememberToken.value = Boolean(activeDatabase.token);
        if (activeDatabase.token) {
          await refreshConfiguredDatabase(activeDatabase);
        }
      }
      editor.updateStoredEncryptionKeyStatus();
    } catch (error) {
      appError.value = getErrorMessage(error);
    } finally {
      loading.value = false;
    }
    weeklyDueTimer = window.setInterval(() => {
      now.value = Date.now();
      maybeCommitWeekly();
    }, 60_000);
    maybeCommitWeekly();
  });

  onUnmounted(() => {
    editor.dispose();
    if (weeklyDueTimer !== undefined) {
      window.clearInterval(weeklyDueTimer);
    }
  });

  function createStore(databaseId: string): LocalDatabaseStore {
    return new LocalDatabaseStore(new IndexedDbLocalDatabaseStorage(databaseId));
  }

  function addDatabase(): void {
    databaseSelectionError.value = "";
    editor.addDatabase();
  }

  function editDatabase(database: GitHubDatabaseConfiguration): void {
    databaseSelectionError.value = "";
    editor.editDatabase(database, activeToken.value);
  }

  function prepareSettings(): void {
    databaseSelectionError.value = "";
    editor.resetForSettings();
  }

  async function connectDatabase(): Promise<void> {
    editor.connectionError.value = "";
    connectionBusy.value = true;
    try {
      const address = parseGitHubRepositoryUrl(editor.connectionUrl.value);
      const token = editor.connectionToken.value.trim();
      const savedKey = editor.keyStorage.get(address.id);
      const passphrase =
        editor.encryptionPassphrase.value || savedKey?.passphrase || "";
      const shouldRememberToken = editor.rememberToken.value;
      const shouldRememberKey = editor.rememberEncryptionKey.value;
      if (!token) {
        throw new TypeError(
          "Enter a GitHub fine-grained personal access token.",
        );
      }
      if (!passphrase) {
        throw new TypeError(
          "Enter or generate the database encryption passphrase.",
        );
      }

      const existing = configuration.value.databases.find(
        (database) => database.id === address.id,
      );
      if (
        editor.editingDatabaseId.value &&
        editor.editingDatabaseId.value !== address.id
      ) {
        throw new Error(
          "The repository URL of a saved database cannot be changed.",
        );
      }
      if (!editor.editingDatabaseId.value && existing) {
        throw new Error(
          "This repository is already configured. Edit it from the database list.",
        );
      }
      const activeTarget = configuration.value.activeDatabaseId === address.id;
      await store.value.flush();
      const targetStore = activeTarget ? store.value : createStore(address.id);
      if (!activeTarget) {
        await targetStore.initialize();
      }
      await targetStore.flush();

      if (savedKey && savedKey.passphrase !== passphrase) {
        throw new Error(
          "A different encryption key is saved for this database. Delete it before connecting with another key.",
        );
      }

      const repository = new GitHubRepository(address, token);
      const remote = await repository.readDatabase(passphrase);
      let context: EncryptionContext;
      let remoteSha: string;
      let trackerFileIds: Record<string, string>;
      let committedTrackerIds: string[];
      let committedTimezone: string;
      let lastCommitAt = existing?.lastCommitAt;
      let lastSyncedAt = existing?.lastSyncedAt;

      if (remote) {
        context = remote.context;
        remoteSha = remote.commitSha;
        trackerFileIds = remote.trackerFileIds;
        committedTrackerIds = remote.snapshot.trackers.map(
          (tracker) => tracker.id,
        );
        committedTimezone = remote.snapshot.timezone;
        lastSyncedAt = new Date().toISOString();
        if (savedKey && savedKey.salt !== context.salt) {
          throw new Error(
            "The saved encryption key belongs to a different database key setup. Delete it before connecting.",
          );
        }
        const localState = targetStore.state.value!;
        const hasLocalData =
          localState.trackers.length > 0 || localState.events.length > 0;
        const preserveLocalTimezone = existing
          ? Boolean(
              existing.committedTimezone &&
              localState.timezone !== existing.committedTimezone,
            )
          : hasLocalData;
        await targetStore.mergeRemoteSnapshot(
          remote.snapshot,
          preserveLocalTimezone,
        );
      } else {
        if (existing) {
          throw new Error(
            "This configured repository is now empty. It was not recreated to avoid replacing an existing database.",
          );
        }
        if (
          !window.confirm(
            "This GitHub repository is completely empty. Create a new encrypted database in it?",
          )
        ) {
          return;
        }
        const contextSalt = savedKey?.salt;
        context = await createEncryptionContext(passphrase, contextSalt);
        const snapshot = toDatabaseSnapshot(targetStore.state.value!);
        const commit = await repository.createDatabase(snapshot, context);
        remoteSha = commit.commitSha;
        trackerFileIds = commit.trackerFileIds;
        committedTrackerIds = snapshot.trackers.map((tracker) => tracker.id);
        committedTimezone = snapshot.timezone;
        await targetStore.markEventsCommitted(snapshot.events);
        lastCommitAt = new Date().toISOString();
        lastSyncedAt = lastCommitAt;
      }

      if (shouldRememberKey) {
        if (savedKey && savedKey.salt !== context.salt) {
          throw new Error(
            "The saved encryption key belongs to a different database key setup. Delete it before saving this key.",
          );
        }
        editor.keyStorage.save(address.id, {
          passphrase,
          salt: context.salt,
        });
      }

      const nextDatabase: GitHubDatabaseConfiguration = {
        ...address,
        name: existing?.name ?? address.repository,
        ...(shouldRememberToken ? { token } : {}),
        configuredAt: existing?.configuredAt ?? new Date().toISOString(),
        committedTimezone,
        lastRemoteSha: remoteSha,
        ...(lastCommitAt ? { lastCommitAt } : {}),
        ...(lastSyncedAt ? { lastSyncedAt } : {}),
        trackerFileIds,
        committedTrackerIds,
      };
      const nextConfiguration: GitHubConfigurationState = {
        version: 1,
        activeDatabaseId: address.id,
        databases: [
          ...configuration.value.databases.filter(
            (database) => database.id !== address.id,
          ),
          nextDatabase,
        ],
      };
      configurationStorage.save(nextConfiguration);
      configuration.value = nextConfiguration;
      store.value = targetStore;
      timezoneInput.value = targetStore.state.value?.timezone ?? "UTC";
      activeEncryptionContext.value = context;
      activeToken.value = token;
      editor.storedEncryptionKeyAvailable.value =
        editor.keyStorage.get(address.id) !== null;
      closeSettings();
      notice.value = remote
        ? "Connected to the encrypted GitHub database. Local pending changes were preserved."
        : "Encrypted database created in the empty repository.";
    } catch (error) {
      editor.connectionError.value = getErrorMessage(error);
    } finally {
      connectionBusy.value = false;
    }
  }

  async function refreshConfiguredDatabase(
    database: GitHubDatabaseConfiguration,
    targetStore: LocalDatabaseStore = store.value,
  ): Promise<void> {
    if (!database.token) {
      return;
    }
    const savedKey = editor.keyStorage.get(database.id);
    if (!savedKey) {
      return;
    }
    const repository = new GitHubRepository(database, database.token);
    const remote = await repository.readDatabase(savedKey.passphrase);
    if (!remote) {
      throw new Error(
        "The configured GitHub repository is empty; it was not modified.",
      );
    }
    const preserveLocalTimezone = Boolean(
      database.committedTimezone &&
      targetStore.state.value?.timezone !== database.committedTimezone,
    );
    await targetStore.mergeRemoteSnapshot(
      remote.snapshot,
      preserveLocalTimezone,
    );
    saveRemoteBaseline(database, remote);
    activeEncryptionContext.value = remote.context;
  }

  async function selectDatabase(databaseId: string): Promise<void> {
    if (
      databaseId === configuration.value.activeDatabaseId ||
      connectionBusy.value
    ) {
      return;
    }
    if (settingsOpen.value) {
      databaseSelectionError.value = "";
    } else {
      appError.value = "";
    }
    notice.value = "";
    connectionBusy.value = true;
    loading.value = true;
    try {
      await store.value.flush();
      const targetStore = createStore(databaseId);
      await targetStore.initialize();
      const nextConfiguration = {
        ...configuration.value,
        activeDatabaseId: databaseId,
      };
      configurationStorage.save(nextConfiguration);
      configuration.value = nextConfiguration;
      store.value = targetStore;
      activeEncryptionContext.value = null;
      timezoneInput.value = targetStore.state.value?.timezone ?? "UTC";
      const database = activeDatabaseConfiguration.value;
      activeToken.value = database?.token ?? "";
      if (!editor.databaseEditorOpen.value) {
        editor.updateStoredEncryptionKeyStatus();
      }
      if (database) {
        await refreshConfiguredDatabase(database, targetStore);
      }
    } catch (error) {
      const message = getErrorMessage(error);
      if (settingsOpen.value) {
        databaseSelectionError.value = message;
      } else {
        appError.value = message;
      }
    } finally {
      loading.value = false;
      connectionBusy.value = false;
    }
  }

  async function commitNow(): Promise<void> {
    appError.value = "";
    notice.value = "";
    const database = activeDatabaseConfiguration.value;
    const context = activeEncryptionContext.value;
    if (!database || !context || !activeToken.value) {
      appError.value =
        "Connect to this GitHub database with its token and encryption passphrase before committing.";
      return;
    }
    if (!hasPendingChanges.value) {
      notice.value = "There are no pending database changes to commit.";
      return;
    }

    if (weeklyCommitDue.value) {
      weeklyCommitScheduler.recordAttempt(Date.now());
    }
    connectionBusy.value = true;
    try {
      const repository = new GitHubRepository(database, activeToken.value);
      const result = await synchronizeDatabase({
        repository,
        store: store.value,
        context,
        committedTimezone: database.committedTimezone,
        commitMessage: makeCommitMessage(),
      });
      if (result.status === "already-current") {
        saveRemoteBaseline(database, result);
        notice.value =
          "The remote database already contains all changes; no new commit was needed.";
        return;
      }

      const updatedDatabase: GitHubDatabaseConfiguration = {
        ...database,
        lastRemoteSha: result.commitSha,
        lastCommitAt: new Date().toISOString(),
        lastSyncedAt: new Date().toISOString(),
        committedTimezone: result.snapshot.timezone,
        trackerFileIds: result.trackerFileIds,
        committedTrackerIds: result.snapshot.trackers.map(
          (tracker) => tracker.id,
        ),
      };
      replaceDatabase(updatedDatabase);
      notice.value = "All included pending changes were committed to GitHub.";
    } catch (error) {
      appError.value = getErrorMessage(error);
    } finally {
      connectionBusy.value = false;
    }
  }

  function maybeCommitWeekly(): void {
    const attemptAt = Date.now();
    if (
      !weeklyCommitScheduler.shouldAttempt({
        due: weeklyCommitDue.value,
        connectionReady: remoteConnectionReady.value,
        loading: loading.value,
        busy: connectionBusy.value,
        now: attemptAt,
      })
    ) {
      return;
    }
    weeklyCommitScheduler.recordAttempt(attemptAt);
    void commitNow();
  }

  function saveRemoteBaseline(
    database: GitHubDatabaseConfiguration,
    remote: Pick<
      RemoteDatabaseRead,
      "commitSha" | "trackerFileIds" | "snapshot"
    >,
  ): void {
    replaceDatabase({
      ...database,
      lastRemoteSha: remote.commitSha,
      lastSyncedAt: new Date().toISOString(),
      trackerFileIds: remote.trackerFileIds,
      committedTrackerIds: remote.snapshot.trackers.map(
        (tracker) => tracker.id,
      ),
      committedTimezone: remote.snapshot.timezone,
    });
  }

  function replaceDatabase(updated: GitHubDatabaseConfiguration): void {
    const nextConfiguration = {
      ...configuration.value,
      databases: configuration.value.databases.map((item) =>
        item.id === updated.id ? updated : item,
      ),
    };
    configurationStorage.save(nextConfiguration);
    configuration.value = nextConfiguration;
  }

  function makeCommitMessage(): string {
    const end = new Date();
    const start = new Date(end.getTime() - WEEK_MS);
    const format = (date: Date) =>
      new Intl.DateTimeFormat("en-GB", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        timeZone: "UTC",
      }).format(date);
    return `Week ${format(start)} - ${format(end)}`;
  }

  async function activateEncryptionKey(): Promise<void> {
    editor.encryptionError.value = "";
    editor.encryptionNotice.value = "";
    try {
      if (!editor.encryptionPassphrase.value) {
        throw new TypeError("Enter or generate an encryption passphrase.");
      }
      const databaseId = configuration.value.activeDatabaseId;
      const stored = editor.keyStorage.get(databaseId);
      if (stored && stored.passphrase !== editor.encryptionPassphrase.value) {
        throw new Error(
          "A different key is saved on this device. Delete that local key before setting another one.",
        );
      }
      const context = await createEncryptionContext(
        editor.encryptionPassphrase.value,
        stored?.salt,
      );
      if (!stored && editor.rememberEncryptionKey.value) {
        editor.keyStorage.save(databaseId, {
          passphrase: editor.encryptionPassphrase.value,
          salt: context.salt,
        });
        editor.storedEncryptionKeyAvailable.value = true;
      }
      activeEncryptionContext.value = context;
      editor.encryptionNotice.value = "Encryption key is ready for this session.";
    } catch (error) {
      editor.encryptionError.value = getErrorMessage(error);
    }
  }

  async function unlockSavedEncryptionKey(): Promise<void> {
    editor.encryptionError.value = "";
    editor.encryptionNotice.value = "";
    try {
      const stored = editor.keyStorage.get(configuration.value.activeDatabaseId);
      if (!stored) {
        throw new Error("No encryption key is saved on this device.");
      }
      activeEncryptionContext.value = await createEncryptionContext(
        stored.passphrase,
        stored.salt,
      );
      editor.encryptionNotice.value =
        "Saved encryption key is ready for this session.";
    } catch (error) {
      editor.encryptionError.value = getErrorMessage(error);
    }
  }

  async function deleteSavedEncryptionKey(): Promise<void> {
    const warning =
      "Deleting the locally stored encryption key may make the database inaccessible unless the key is available elsewhere.";
    if (!window.confirm(warning)) {
      return;
    }
    editor.encryptionError.value = "";
    editor.encryptionNotice.value = "";
    try {
      if (!editor.editingDatabaseId.value) {
        throw new Error("Select a saved database before deleting its key.");
      }
      editor.keyStorage.delete(editor.editingDatabaseId.value);
      editor.storedEncryptionKeyAvailable.value = false;
      editor.rememberEncryptionKey.value = false;
      if (editor.editingActiveDatabase.value) {
        activeEncryptionContext.value = null;
      }
      editor.encryptionPassphrase.value = "";
      editor.generatedPassphrase.value = "";
      editor.encryptionNotice.value =
        "Local encryption key deleted. Your local data was not modified.";
    } catch (error) {
      editor.encryptionError.value = getErrorMessage(error);
    }
  }

  return {
    editor,
    configuration,
    store,
    state,
    connectionBusy,
    databaseSelectionError,
    activeEncryptionContext,
    activeToken,
    activeDatabaseConfiguration,
    hasPendingChanges,
    weeklyCommitDue,
    remoteConnectionReady,
    addDatabase,
    editDatabase,
    prepareSettings,
    connectDatabase,
    selectDatabase,
    commitNow,
    saveRemoteBaseline,
    activateEncryptionKey,
    unlockSavedEncryptionKey,
    deleteSavedEncryptionKey,
  };
}
