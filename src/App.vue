<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from "vue";
import EventDialog from "./components/EventDialog.vue";
import EventHistory from "./components/EventHistory.vue";
import TrackerCard from "./components/TrackerCard.vue";
import TrackerCreateDialog from "./components/TrackerCreateDialog.vue";
import { IndexedDbLocalDatabaseStorage } from "./services/localDatabaseStorage";
import { LocalDatabaseStore } from "./stores/localDatabaseStore";
import {
  LocalStorageGitHubConfigurationStorage,
} from "./services/githubConfigurationStorage";
import {
  GitHubConflictError,
  GitHubRepository,
  parseGitHubRepositoryUrl,
  type RemoteDatabaseRead,
} from "./services/githubRepository";
import { toDatabaseSnapshot } from "./types/localDatabase";
import type {
  GitHubConfigurationState,
  GitHubDatabaseConfiguration,
} from "./types/github";
import {
  createEncryptionContext,
  generateSecurePassphrase,
  type EncryptionContext,
} from "./services/encryption";
import { LocalStorageEncryptionKeyStorage } from "./services/encryptionKeyStorage";
import type { Event } from "./types/event";
import type { LocalEventUpdate } from "./types/localDatabase";
import type { NewTracker, Tracker } from "./types/tracker";
import type { TimerSession } from "./services/timerSession";
import "./style.css";

type View = "tracking" | "history" | "analysis";

const configurationStorage = new LocalStorageGitHubConfigurationStorage();
const configuration = shallowRef<GitHubConfigurationState>({
  version: 1,
  activeDatabaseId: "local-database",
  databases: [],
});
const store = shallowRef(
  new LocalDatabaseStore(new IndexedDbLocalDatabaseStorage()),
);
const encryptionKeyStorage = new LocalStorageEncryptionKeyStorage();
const state = computed(() => store.value.state.value);
const activeView = ref<View>("tracking");
const loading = ref(true);
const appError = ref("");
const notice = ref("");
const createDialogOpen = ref(false);
const eventDialogOpen = ref(false);
const settingsOpen = ref(false);
const settingsError = ref("");
const encryptionError = ref("");
const encryptionNotice = ref("");
const encryptionPassphrase = ref("");
const generatedPassphrase = ref("");
const showPassphrase = ref(false);
const rememberEncryptionKey = ref(false);
const storedEncryptionKeyAvailable = ref(false);
const activeEncryptionContext = shallowRef<EncryptionContext | null>(null);
const activeToken = ref("");
const connectionUrl = ref("");
const connectionToken = ref("");
const rememberToken = ref(false);
const connectionError = ref("");
const connectionBusy = ref(false);
const now = ref(Date.now());
const selectedTracker = ref<Tracker | null>(null);
const editingEvent = ref<Event | null>(null);
const timezoneInput = ref("");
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
  const committed = new Set(activeDatabaseConfiguration.value?.committedTrackerIds ?? []);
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
        state.value?.timezone !== activeDatabaseConfiguration.value.committedTimezone,
    ),
);
const weeklyCommitDue = computed(() => {
  const database = activeDatabaseConfiguration.value;
  const lastCommit = database?.lastCommitAt ?? database?.configuredAt;
  return Boolean(
    database &&
      hasPendingChanges.value &&
      lastCommit &&
      now.value - Date.parse(lastCommit) >= 7 * 24 * 60 * 60 * 1000,
  );
});
const activeEncryptionKeyId = computed(() => configuration.value.activeDatabaseId);
const remoteConnectionReady = computed(
  () => Boolean(activeDatabaseConfiguration.value && activeToken.value && activeEncryptionContext.value),
);

const pageTitle = computed(() => {
  if (activeView.value === "history") {
    return "Event history";
  }
  if (activeView.value === "analysis") {
    return "Analysis";
  }
  return "Your trackers";
});

onMounted(async () => {
  try {
    configuration.value = configurationStorage.load();
    store.value = createStore(configuration.value.activeDatabaseId);
    await store.value.initialize();
    timezoneInput.value = state.value?.timezone ?? "UTC";
    const activeDatabase = activeDatabaseConfiguration.value;
    if (activeDatabase) {
      connectionUrl.value = activeDatabase.url;
      connectionToken.value = activeDatabase.token ?? "";
      activeToken.value = activeDatabase.token ?? "";
      rememberToken.value = Boolean(activeDatabase.token);
      if (activeDatabase.token) {
        await refreshConfiguredDatabase(activeDatabase);
      }
    }
    updateStoredEncryptionKeyStatus();
  } catch (error) {
    appError.value = getErrorMessage(error);
  } finally {
    loading.value = false;
  }
  weeklyDueTimer = window.setInterval(() => {
    now.value = Date.now();
  }, 60_000);
});

onUnmounted(() => {
  if (weeklyDueTimer !== undefined) {
    window.clearInterval(weeklyDueTimer);
  }
});

function createStore(databaseId: string): LocalDatabaseStore {
  return new LocalDatabaseStore(new IndexedDbLocalDatabaseStorage(databaseId));
}

function selectDatabaseFromEvent(event: globalThis.Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) {
    void selectDatabase(target.value);
  }
}

function prepareNewDatabase(): void {
  connectionUrl.value = "";
  connectionToken.value = "";
  rememberToken.value = false;
  encryptionPassphrase.value = "";
  generatedPassphrase.value = "";
  connectionError.value = "";
}

function updateStoredEncryptionKeyStatus(): void {
  try {
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(activeEncryptionKeyId.value) !== null;
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
}

async function connectDatabase(): Promise<void> {
  connectionError.value = "";
  connectionBusy.value = true;
  try {
    const address = parseGitHubRepositoryUrl(connectionUrl.value);
    const token = connectionToken.value.trim();
    const savedKey = encryptionKeyStorage.get(address.id);
    const passphrase = encryptionPassphrase.value || savedKey?.passphrase || "";
    const shouldRememberToken = rememberToken.value;
    const shouldRememberKey = rememberEncryptionKey.value;
    if (!token) {
      throw new TypeError("Enter a GitHub fine-grained personal access token.");
    }
    if (!passphrase) {
      throw new TypeError("Enter or generate the database encryption passphrase.");
    }

    const existing = configuration.value.databases.find(
      (database) => database.id === address.id,
    );
    const activeTarget = configuration.value.activeDatabaseId === address.id;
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

    if (remote) {
      context = remote.context;
      remoteSha = remote.commitSha;
      trackerFileIds = remote.trackerFileIds;
      committedTrackerIds = remote.snapshot.trackers.map((tracker) => tracker.id);
      committedTimezone = remote.snapshot.timezone;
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
      await targetStore.mergeRemoteSnapshot(remote.snapshot, preserveLocalTimezone);
    } else {
      if (existing) {
        throw new Error(
          "This configured repository is now empty. It was not recreated to avoid replacing an existing database.",
        );
      }
      if (!window.confirm(
        "This GitHub repository is completely empty. Create a new encrypted database in it?",
      )) {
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
    }

    if (shouldRememberKey) {
      if (savedKey && savedKey.salt !== context.salt) {
        throw new Error(
          "The saved encryption key belongs to a different database key setup. Delete it before saving this key.",
        );
      }
      encryptionKeyStorage.save(address.id, {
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
      trackerFileIds,
      committedTrackerIds,
    };
    const nextConfiguration: GitHubConfigurationState = {
      version: 1,
      activeDatabaseId: address.id,
      databases: [
        ...configuration.value.databases.filter((database) => database.id !== address.id),
        nextDatabase,
      ],
    };
    configurationStorage.save(nextConfiguration);
    configuration.value = nextConfiguration;
    store.value = targetStore;
    timezoneInput.value = targetStore.state.value?.timezone ?? "UTC";
    activeEncryptionContext.value = context;
    activeToken.value = token;
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(address.id) !== null;
    settingsOpen.value = false;
    notice.value = remote
      ? "Connected to the encrypted GitHub database. Local pending changes were preserved."
      : "Encrypted database created in the empty repository.";
  } catch (error) {
    connectionError.value = getErrorMessage(error);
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
  const savedKey = encryptionKeyStorage.get(database.id);
  if (!savedKey) {
    return;
  }
  const repository = new GitHubRepository(database, database.token);
  const remote = await repository.readDatabase(savedKey.passphrase);
  if (!remote) {
    throw new Error("The configured GitHub repository is empty; it was not modified.");
  }
  const preserveLocalTimezone = Boolean(
    database.committedTimezone &&
      targetStore.state.value?.timezone !== database.committedTimezone,
  );
  await targetStore.mergeRemoteSnapshot(remote.snapshot, preserveLocalTimezone);
  const refreshedDatabase: GitHubDatabaseConfiguration = {
    ...database,
    lastRemoteSha: remote.commitSha,
    trackerFileIds: remote.trackerFileIds,
    committedTrackerIds: remote.snapshot.trackers.map((tracker) => tracker.id),
    committedTimezone: remote.snapshot.timezone,
  };
  const nextConfiguration = {
    ...configuration.value,
    databases: configuration.value.databases.map((item) =>
      item.id === database.id ? refreshedDatabase : item,
    ),
  };
  configurationStorage.save(nextConfiguration);
  configuration.value = nextConfiguration;
  activeEncryptionContext.value = remote.context;
}

async function selectDatabase(databaseId: string): Promise<void> {
  if (
    databaseId === configuration.value.activeDatabaseId ||
    connectionBusy.value
  ) {
    return;
  }
  appError.value = "";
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
    connectionUrl.value = database?.url ?? "";
    connectionToken.value = database?.token ?? "";
    rememberToken.value = Boolean(database?.token);
    updateStoredEncryptionKeyStatus();
    if (database) {
      await refreshConfiguredDatabase(database, targetStore);
    }
  } catch (error) {
    appError.value = getErrorMessage(error);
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

  connectionBusy.value = true;
  try {
    await store.value.flush();
    const repository = new GitHubRepository(database, activeToken.value);
    const remote = await repository.readDatabaseWithContext(context);
    if (!remote) {
      throw new Error("The configured GitHub repository is empty; no commit was made.");
    }
    const preserveLocalTimezone = Boolean(
      database.committedTimezone &&
        store.value.state.value?.timezone !== database.committedTimezone,
    );
    await store.value.mergeRemoteSnapshot(remote.snapshot, preserveLocalTimezone);
    if (!hasUnpublishedSnapshot(remote.snapshot)) {
      saveRemoteBaseline(database, remote);
      notice.value = "The remote database already contains all changes; no new commit was needed.";
      return;
    }

    let snapshot = toDatabaseSnapshot(store.value.state.value!);
    let includedEvents = snapshot.events;
    let trackerIds = snapshot.trackers.map((tracker) => tracker.id);
    let commit;
    try {
      commit = await repository.commitDatabase(
        snapshot,
        context,
        remote.commitSha,
        remote.trackerFileIds,
        makeCommitMessage(),
      );
    } catch (error) {
      if (!(error instanceof GitHubConflictError)) {
        throw error;
      }
      const refreshed = await repository.readDatabaseWithContext(context);
      if (!refreshed) {
        throw error;
      }
      const preserveLocalTimezone = Boolean(
        database.committedTimezone &&
          store.value.state.value?.timezone !== database.committedTimezone,
      );
      await store.value.mergeRemoteSnapshot(refreshed.snapshot, preserveLocalTimezone);
      if (!hasUnpublishedSnapshot(refreshed.snapshot)) {
        saveRemoteBaseline(database, refreshed);
        notice.value = "The remote database already contains all changes; no new commit was needed.";
        return;
      }
      snapshot = toDatabaseSnapshot(store.value.state.value!);
      includedEvents = snapshot.events;
      trackerIds = snapshot.trackers.map((tracker) => tracker.id);
      commit = await repository.commitDatabase(
        snapshot,
        context,
        refreshed.commitSha,
        refreshed.trackerFileIds,
        makeCommitMessage(),
      );
    }

    await store.value.markEventsCommitted(includedEvents);
    const updatedDatabase: GitHubDatabaseConfiguration = {
      ...database,
      lastRemoteSha: commit.commitSha,
      lastCommitAt: new Date().toISOString(),
      committedTimezone: snapshot.timezone,
      trackerFileIds: commit.trackerFileIds,
      committedTrackerIds: [...new Set([
        ...database.committedTrackerIds,
        ...trackerIds,
      ])],
    };
    const nextConfiguration = {
      ...configuration.value,
      databases: configuration.value.databases.map((item) =>
        item.id === database.id ? updatedDatabase : item,
      ),
    };
    configurationStorage.save(nextConfiguration);
    configuration.value = nextConfiguration;
    notice.value = "All included pending changes were committed to GitHub.";
  } catch (error) {
    appError.value = getErrorMessage(error);
  } finally {
    connectionBusy.value = false;
  }
}

function hasUnpublishedSnapshot(remoteSnapshot: RemoteDatabaseRead["snapshot"]): boolean {
  const local = store.value.state.value!;
  const committedTrackerIds = new Set(
    remoteSnapshot.trackers.map((tracker) => tracker.id),
  );
  return (
    local.events.some((record) => record.status === "pending") ||
    local.trackers.some((tracker) => !committedTrackerIds.has(tracker.id)) ||
    local.timezone !== remoteSnapshot.timezone
  );
}

function saveRemoteBaseline(
  database: GitHubDatabaseConfiguration,
  remote: RemoteDatabaseRead,
): void {
  const updatedDatabase: GitHubDatabaseConfiguration = {
    ...database,
    lastRemoteSha: remote.commitSha,
    trackerFileIds: remote.trackerFileIds,
    committedTrackerIds: remote.snapshot.trackers.map((tracker) => tracker.id),
    committedTimezone: remote.snapshot.timezone,
  };
  const nextConfiguration = {
    ...configuration.value,
    databases: configuration.value.databases.map((item) =>
      item.id === database.id ? updatedDatabase : item,
    ),
  };
  configurationStorage.save(nextConfiguration);
  configuration.value = nextConfiguration;
}

function makeCommitMessage(): string {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
  const format = (date: Date) =>
    new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone: "UTC",
    }).format(date);
  return `Week ${format(start)} - ${format(end)}`;
}

function eventsFor(trackerId: string) {
  return state.value?.events.filter((record) => record.event.trackerId === trackerId) ?? [];
}

function sessionFor(trackerId: string): TimerSession | undefined {
  return state.value?.timerSessions.find((session) => session.trackerId === trackerId);
}

function openManualEntry(tracker: Tracker): void {
  appError.value = "";
  notice.value = "";
  selectedTracker.value = tracker;
  editingEvent.value = null;
  eventDialogOpen.value = true;
}

function openEditEvent(event: Event): void {
  appError.value = "";
  notice.value = "";
  const tracker = state.value?.trackers.find((item) => item.id === event.trackerId);
  if (!tracker) {
    appError.value = "This event references a tracker that is not available locally.";
    return;
  }
  selectedTracker.value = tracker;
  editingEvent.value = event;
  eventDialogOpen.value = true;
}

function openCreateDialog(): void {
  appError.value = "";
  notice.value = "";
  createDialogOpen.value = true;
}

function openSettings(): void {
  appError.value = "";
  notice.value = "";
  settingsError.value = "";
  encryptionError.value = "";
  encryptionNotice.value = "";
  encryptionPassphrase.value = "";
  generatedPassphrase.value = "";
  rememberEncryptionKey.value = false;
  showPassphrase.value = false;
  timezoneInput.value = state.value?.timezone ?? "UTC";
  connectionUrl.value = activeDatabaseConfiguration.value?.url ?? "";
  connectionToken.value =
    activeDatabaseConfiguration.value?.token ?? activeToken.value;
  rememberToken.value = Boolean(activeDatabaseConfiguration.value?.token);
  connectionError.value = "";
  try {
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(activeEncryptionKeyId.value) !== null;
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
  settingsOpen.value = true;
}

function closeEventDialog(): void {
  eventDialogOpen.value = false;
  selectedTracker.value = null;
  editingEvent.value = null;
}

async function createTracker(definition: NewTracker): Promise<void> {
  await runSafely(async () => {
    await store.value.addTracker(definition);
    createDialogOpen.value = false;
    notice.value = "Tracker saved locally.";
  });
}

async function trackNow(trackerId: string, value?: number): Promise<void> {
  await runSafely(async () => {
    await store.value.trackNow(trackerId, value);
    notice.value = "Event saved locally and pending sync.";
  });
}

async function handleTimerAction(
  trackerId: string,
  action: "start" | "pause" | "resume" | "stop",
): Promise<void> {
  await runSafely(async () => {
    if (action === "start") {
      await store.value.startTimer(trackerId);
    } else if (action === "pause") {
      await store.value.pauseTimer(trackerId);
    } else if (action === "resume") {
      await store.value.resumeTimer(trackerId);
    } else {
      await store.value.stopTimer(trackerId);
    }
    notice.value =
      action === "stop"
        ? "Timer stopped. Event saved locally and pending sync."
        : "Timer state saved locally.";
  });
}

async function saveCreatedEvent(event: Event): Promise<void> {
  await runSafely(async () => {
    await store.value.addEvent(event);
    closeEventDialog();
    notice.value = "Event saved locally and pending sync.";
  });
}

async function saveEventEdit(payload: {
  eventId: string;
  update: LocalEventUpdate;
}): Promise<void> {
  await runSafely(async () => {
    await store.value.editEvent(payload.eventId, payload.update);
    closeEventDialog();
    notice.value = "Pending event changes saved locally.";
  });
}

async function deleteEvent(eventId: string): Promise<void> {
  const record = state.value?.events.find((item) => item.event.id === eventId);
  if (!record || record.status !== "pending") {
    appError.value = "Only pending local events can be deleted.";
    return;
  }
  if (!window.confirm("Delete this pending event? It will be removed from the local working copy.")) {
    return;
  }
  await runSafely(async () => {
    await store.value.deleteEvent(eventId);
    notice.value = "Pending event deleted locally.";
  });
}

async function saveTimezone(): Promise<void> {
  settingsError.value = "";
  try {
    await store.value.setTimezone(timezoneInput.value.trim());
    settingsOpen.value = false;
    notice.value = "Timezone preference saved locally.";
  } catch (error) {
    settingsError.value = getErrorMessage(error);
  }
}

function generatePassphrase(): void {
  encryptionError.value = "";
  encryptionNotice.value = "";
  try {
    generatedPassphrase.value = generateSecurePassphrase();
    encryptionPassphrase.value = generatedPassphrase.value;
    showPassphrase.value = true;
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
}

async function useEncryptionKey(): Promise<void> {
  encryptionError.value = "";
  encryptionNotice.value = "";
  try {
    if (!encryptionPassphrase.value) {
      throw new TypeError("Enter or generate an encryption passphrase.");
    }
    const stored = encryptionKeyStorage.get(activeEncryptionKeyId.value);
    if (stored && stored.passphrase !== encryptionPassphrase.value) {
      throw new Error(
        "A different key is saved on this device. Delete that local key before setting another one.",
      );
    }
    const context = await createEncryptionContext(
      encryptionPassphrase.value,
      stored?.salt,
    );
    if (!stored && rememberEncryptionKey.value) {
      encryptionKeyStorage.save(activeEncryptionKeyId.value, {
        passphrase: encryptionPassphrase.value,
        salt: context.salt,
      });
      storedEncryptionKeyAvailable.value = true;
    }
    activeEncryptionContext.value = context;
    encryptionNotice.value = "Encryption key is ready for this session.";
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
}

async function unlockSavedEncryptionKey(): Promise<void> {
  encryptionError.value = "";
  encryptionNotice.value = "";
  try {
    const stored = encryptionKeyStorage.get(activeEncryptionKeyId.value);
    if (!stored) {
      throw new Error("No encryption key is saved on this device.");
    }
    activeEncryptionContext.value = await createEncryptionContext(
      stored.passphrase,
      stored.salt,
    );
    encryptionNotice.value = "Saved encryption key is ready for this session.";
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
}

async function deleteSavedEncryptionKey(): Promise<void> {
  const warning =
    "Deleting the locally stored encryption key may make the database inaccessible unless the key is available elsewhere.";
  if (!window.confirm(warning)) {
    return;
  }
  encryptionError.value = "";
  encryptionNotice.value = "";
  try {
    encryptionKeyStorage.delete(activeEncryptionKeyId.value);
    storedEncryptionKeyAvailable.value = false;
    activeEncryptionContext.value = null;
    encryptionPassphrase.value = "";
    generatedPassphrase.value = "";
    encryptionNotice.value = "Local encryption key deleted. Your local data was not modified.";
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
}

async function copyGeneratedPassphrase(): Promise<void> {
  encryptionError.value = "";
  encryptionNotice.value = "";
  try {
    await navigator.clipboard.writeText(generatedPassphrase.value);
    encryptionNotice.value = "Generated passphrase copied.";
  } catch (error) {
    encryptionError.value = `Could not copy the passphrase: ${getErrorMessage(error)}`;
  }
}

async function runSafely(action: () => Promise<void>): Promise<void> {
  appError.value = "";
  notice.value = "";
  try {
    await action();
  } catch (error) {
    appError.value = getErrorMessage(error);
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The operation could not be completed.";
}
</script>

<template>
  <div class="app-shell">
    <header class="topbar">
      <a class="brand" href="#" @click.prevent="activeView = 'tracking'">
        <span class="brand-mark">◈</span>
        <span>Daymark</span>
      </a>

      <nav class="primary-nav" aria-label="Primary navigation">
        <button
          type="button"
          :class="{ active: activeView === 'tracking' }"
          @click="activeView = 'tracking'"
        >
          Tracking
        </button>
        <button
          type="button"
          :class="{ active: activeView === 'history' }"
          @click="activeView = 'history'"
        >
          History
        </button>
        <button
          type="button"
          :class="{ active: activeView === 'analysis' }"
          @click="activeView = 'analysis'"
        >
          Analysis
        </button>
      </nav>

      <button
        class="settings-button"
        type="button"
        aria-label="Settings"
        @click="openSettings"
      >
        <span aria-hidden="true">⚙</span>
        <span class="settings-label">Settings</span>
      </button>
    </header>

    <main class="main-content">
      <div v-if="loading" class="loading-state" role="status">Opening your local tracker…</div>

      <section v-else-if="appError && !state" class="storage-error" role="alert">
        <div class="empty-icon">!</div>
        <h1>Local data is unavailable</h1>
        <p>{{ appError }}</p>
        <p class="muted">Your data has not been overwritten. Check browser storage access and reload.</p>
      </section>

      <template v-else-if="state">
        <div v-if="appError" class="inline-alert" role="alert">
          <span>{{ appError }}</span>
          <button class="icon-button" type="button" aria-label="Dismiss error" @click="appError = ''">
            ×
          </button>
        </div>
        <p v-if="notice" class="save-notice" role="status">{{ notice }}</p>

        <header class="page-heading">
          <div>
            <p class="eyebrow">
              {{ activeDatabaseConfiguration?.name ?? "Local database" }} · {{ state.timezone }}
            </p>
            <h1>{{ pageTitle }}</h1>
            <p class="muted page-subtitle">
              {{
                activeDatabaseConfiguration && !remoteConnectionReady
                  ? "Reconnect with your token and passphrase in Settings to sync this database."
                  : "Local changes stay available offline and remain pending until committed."
              }}
            </p>
          </div>
          <div class="page-actions">
            <label class="database-switcher">
              <span>Database</span>
              <select
                :value="configuration.activeDatabaseId"
                aria-label="Select database"
                :disabled="connectionBusy"
                @change="selectDatabaseFromEvent"
              >
                <option value="local-database">Local only</option>
                <option
                  v-for="database in configuration.databases"
                  :key="database.id"
                  :value="database.id"
                >
                  {{ database.name }}
                </option>
              </select>
            </label>
            <button
              v-if="!activeDatabaseConfiguration"
              class="button button-quiet"
              type="button"
              :disabled="connectionBusy"
              @click="openSettings"
            >
              Add GitHub database
            </button>
            <button
              v-if="activeView === 'tracking'"
              class="button button-primary desktop-add"
              type="button"
              :disabled="connectionBusy"
              @click="openCreateDialog"
            >
              <span aria-hidden="true">＋</span> Add tracker
            </button>
            <button
              v-if="activeDatabaseConfiguration"
              class="button button-quiet"
              type="button"
              :disabled="connectionBusy || !hasPendingChanges"
              @click="commitNow"
            >
              {{ connectionBusy ? "Working…" : "Commit now" }}
            </button>
            <p v-if="weeklyCommitDue" class="weekly-due" role="status">
              Weekly commit is due.
            </p>
          </div>
        </header>

        <section v-if="activeView === 'tracking'" class="tracker-list">
          <div v-if="state.trackers.length === 0" class="empty-card welcome-card">
            <span class="empty-icon">✳</span>
            <h2>Start with one small thing</h2>
            <p class="muted">
              Create a tracker for a moment, a timer, or a number you want to remember.
            </p>
            <button
              class="button button-primary"
              type="button"
              :disabled="connectionBusy"
              @click="openCreateDialog"
            >
              Create your first tracker
            </button>
          </div>

          <TrackerCard
            v-for="tracker in state.trackers"
            :key="tracker.id"
            :tracker="tracker"
            :timezone="state.timezone"
            :events="eventsFor(tracker.id)"
            :session="sessionFor(tracker.id)"
              :disabled="connectionBusy"
            @track="(value) => trackNow(tracker.id, value)"
            @timer="(action) => handleTimerAction(tracker.id, action)"
            @manual="openManualEntry(tracker)"
          />
        </section>

        <EventHistory
          v-else-if="activeView === 'history'"
          :events="state.events"
          :trackers="state.trackers"
          :activity="state.activity"
          :timezone="state.timezone"
          :disabled="connectionBusy"
          @edit="openEditEvent"
          @delete="deleteEvent"
        />

        <section v-else class="empty-card analysis-placeholder">
          <span class="empty-icon">◌</span>
          <h2>Your patterns will appear here</h2>
          <p class="muted">Analysis and visualizations are planned for a later phase.</p>
        </section>
      </template>
    </main>

    <button
      v-if="!loading && state && activeView === 'tracking'"
      class="floating-add"
      type="button"
      aria-label="Create tracker"
      :disabled="connectionBusy"
      @click="openCreateDialog"
    >
      +
    </button>

    <TrackerCreateDialog
      :open="createDialogOpen"
      :save-error="appError"
      :disabled="connectionBusy"
      @cancel="createDialogOpen = false"
      @save="createTracker"
    />

    <EventDialog
      v-if="selectedTracker"
      :open="eventDialogOpen"
      :tracker="selectedTracker"
      :timezone="state?.timezone ?? 'UTC'"
      :event="editingEvent ?? undefined"
      :save-error="appError"
      :disabled="connectionBusy"
      @cancel="closeEventDialog"
      @create="saveCreatedEvent"
      @edit="saveEventEdit"
    />

    <div v-if="settingsOpen && state" class="modal-backdrop" @click.self="settingsOpen = false">
      <section
        class="modal-panel settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
      >
        <header class="modal-header">
          <div>
            <p class="eyebrow">Preferences</p>
            <h2 id="settings-title">Settings</h2>
          </div>
          <button class="icon-button" type="button" aria-label="Close settings" @click="settingsOpen = false">
            ×
          </button>
        </header>
        <form class="form-stack settings-form" @submit.prevent="saveTimezone">
          <label>
            IANA timezone
            <input
              v-model="timezoneInput"
              :disabled="connectionBusy"
              required
              placeholder="Europe/Berlin"
            />
          </label>
          <p class="helper-text">
            Local dates are interpreted in this timezone. Use a name such as Europe/Berlin or America/New_York.
          </p>
          <p v-if="settingsError" class="form-error" role="alert">{{ settingsError }}</p>
          <footer class="modal-actions">
            <button class="button button-quiet" type="button" @click="settingsOpen = false">Cancel</button>
            <button
              class="button button-primary"
              type="submit"
              :disabled="connectionBusy"
            >
              Save settings
            </button>
          </footer>
        </form>

        <section class="github-settings" aria-labelledby="github-settings-title">
          <div class="encryption-heading">
            <div>
              <p class="eyebrow">Encrypted remote storage</p>
              <h3 id="github-settings-title">GitHub database</h3>
            </div>
            <button
              v-if="activeDatabaseConfiguration"
              class="text-button"
              type="button"
              :disabled="connectionBusy"
              @click="prepareNewDatabase"
            >
              Add another
            </button>
          </div>
          <label>
            GitHub repository URL
            <input
              v-model="connectionUrl"
              :disabled="connectionBusy"
              autocomplete="url"
              placeholder="https://github.com/owner/repository"
            />
          </label>
          <label>
            Fine-grained personal access token
            <input
              v-model="connectionToken"
              :disabled="connectionBusy"
              type="password"
              autocomplete="off"
              placeholder="Token with access to this repository"
            />
          </label>
          <label class="remember-key">
            <input v-model="rememberToken" type="checkbox" :disabled="connectionBusy" />
            <span>Remember this GitHub token on this device</span>
          </label>
          <p class="helper-text">
            Use a fine-grained token with Contents read/write access to this repository. Remembered credentials are readable by anyone with access to this browser profile; neither is uploaded to GitHub.
          </p>
          <p v-if="connectionError" class="form-error" role="alert">
            {{ connectionError }}
          </p>
        </section>

        <section class="encryption-settings" aria-labelledby="encryption-settings-title">
          <div class="encryption-heading">
            <div>
              <p class="eyebrow">At-rest repository protection</p>
              <h3 id="encryption-settings-title">Encryption key</h3>
            </div>
            <span class="key-status" :class="{ 'key-active': activeEncryptionContext }">
              {{
                activeEncryptionContext
                  ? "Ready this session"
                  : storedEncryptionKeyAvailable
                    ? "Saved on this device"
                    : "Not configured"
              }}
            </span>
          </div>

          <p class="helper-text">
            A passphrase will protect encrypted GitHub files. More than 20 characters is recommended; the generated key uses 32 random characters. The current local working copy stays in browser storage, and deleting a saved key does not erase it or change GitHub.
          </p>

          <div class="key-entry">
            <label>
              Encryption passphrase
              <div class="password-control">
                <input
                  v-model="encryptionPassphrase"
                  :disabled="connectionBusy"
                  :type="showPassphrase ? 'text' : 'password'"
                  autocomplete="new-password"
                  placeholder="Enter a passphrase"
                />
                <button
                  class="text-button"
                  type="button"
                  :disabled="connectionBusy"
                  @click="showPassphrase = !showPassphrase"
                >
                  {{ showPassphrase ? "Hide" : "Show" }}
                </button>
              </div>
            </label>
            <button
              class="button button-quiet"
              type="button"
              :disabled="connectionBusy"
              @click="generatePassphrase"
            >
              Generate secure key
            </button>
          </div>

          <div v-if="generatedPassphrase" class="generated-key" role="status">
            <p>Save this passphrase somewhere safe. It cannot be recovered if lost.</p>
            <code>{{ generatedPassphrase }}</code>
            <button
              class="text-button"
              type="button"
              :disabled="connectionBusy"
              @click="copyGeneratedPassphrase"
            >
              Copy passphrase
            </button>
          </div>

          <label class="remember-key">
            <input
              v-model="rememberEncryptionKey"
              type="checkbox"
              :disabled="connectionBusy"
            />
            <span>Remember this passphrase on this device for convenience</span>
          </label>
          <p class="helper-text">
            A locally remembered passphrase is readable by anyone with access to this browser profile.
          </p>

          <p v-if="encryptionNotice" class="save-notice" role="status">
            {{ encryptionNotice }}
          </p>
          <div class="key-actions">
            <button
              class="button button-primary"
              type="button"
              :disabled="connectionBusy"
              @click="useEncryptionKey"
            >
              Use key for this session
            </button>
            <button
              class="button button-primary"
              type="button"
              :disabled="connectionBusy"
              @click="connectDatabase"
            >
              {{ connectionBusy ? "Connecting…" : "Connect or initialize" }}
            </button>
            <button
              v-if="storedEncryptionKeyAvailable"
              class="button button-quiet"
              type="button"
              :disabled="connectionBusy"
              @click="unlockSavedEncryptionKey"
            >
              Use saved key
            </button>
          </div>

          <div v-if="storedEncryptionKeyAvailable" class="delete-key-warning">
            <p>
              Deleting the locally stored encryption key may make the database inaccessible unless the key is available elsewhere.
            </p>
            <button
              class="text-button text-danger"
              type="button"
              :disabled="connectionBusy"
              @click="deleteSavedEncryptionKey"
            >
              Delete locally stored key
            </button>
          </div>
          <p v-if="encryptionError" class="form-error" role="alert">{{ encryptionError }}</p>
        </section>
      </section>
    </div>

    <footer class="app-footer">
      <span>Private by design</span>
      <span>Local data · {{ state?.timezone ?? "…" }}</span>
    </footer>
  </div>
</template>
