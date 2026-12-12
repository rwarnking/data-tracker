<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import QRCode from "qrcode";
import AnalysisView from "./components/AnalysisView.vue";
import ImportDialog from "./components/ImportDialog.vue";
import EventDialog from "./components/EventDialog.vue";
import EventHistory from "./components/EventHistory.vue";
import TrackerCard from "./components/TrackerCard.vue";
import TrackerCreateDialog from "./components/TrackerCreateDialog.vue";
import DatabaseQrScanner from "./components/DatabaseQrScanner.vue";
import { IndexedDbLocalDatabaseStorage } from "./services/localDatabaseStorage";
import { LocalDatabaseStore } from "./stores/localDatabaseStore";
import { LocalStorageGitHubConfigurationStorage } from "./services/githubConfigurationStorage";
import {
  GitHubRepository,
  parseGitHubRepositoryUrl,
  type RemoteDatabaseRead,
} from "./services/githubRepository";
import { toDatabaseSnapshot } from "./types/localDatabase";
import { synchronizeDatabase } from "./services/synchronization";
import { createDataExport } from "./services/dataTransfer";
import { WeeklyCommitScheduler } from "./services/weeklyCommit";
import { decodeDatabaseQr, encodeDatabaseQr } from "./services/databaseQr";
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
const weeklyCommitScheduler = new WeeklyCommitScheduler();
const state = computed(() => store.value.state.value);
const activeView = ref<View>("tracking");
const loading = ref(true);
const appError = ref("");
const notice = ref("");
const createDialogOpen = ref(false);
const eventDialogOpen = ref(false);
const settingsOpen = ref(false);
const settingsError = ref("");
const databaseSelectionError = ref("");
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
const databaseEditorOpen = ref(false);
const editingDatabaseId = ref<string | null>(null);
const qrImage = ref("");
const qrError = ref("");
const qrScannerOpen = ref(false);
const importDialogOpen = ref(false);
const importError = ref("");
const importSaving = ref(false);
const exportBusy = ref(false);
const exportError = ref("");
const now = ref(Date.now());
const selectedTracker = ref<Tracker | null>(null);
const editingEvent = ref<Event | null>(null);
const timezoneInput = ref("");
let weeklyDueTimer: number | undefined;
let qrGeneration = 0;

const activeDatabaseConfiguration = computed(() =>
  configuration.value.databases.find(
    (database) => database.id === configuration.value.activeDatabaseId,
  ),
);
const editingActiveDatabase = computed(
  () =>
    editingDatabaseId.value !== null &&
    editingDatabaseId.value === configuration.value.activeDatabaseId,
);
const hasModalOpen = computed(
  () =>
    createDialogOpen.value ||
    eventDialogOpen.value ||
    settingsOpen.value ||
    importDialogOpen.value ||
    Boolean(qrImage.value) ||
    qrScannerOpen.value,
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
    now.value - Date.parse(lastCommit) >= 7 * 24 * 60 * 60 * 1000,
  );
});
const activeEncryptionKeyId = computed(
  () => configuration.value.activeDatabaseId,
);
const remoteConnectionReady = computed(() =>
  Boolean(
    activeDatabaseConfiguration.value &&
    activeToken.value &&
    activeEncryptionContext.value,
  ),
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

watch([weeklyCommitDue, remoteConnectionReady, loading, connectionBusy], () =>
  maybeCommitWeekly(),
);
watch(
  hasModalOpen,
  (open) => {
    document.documentElement.classList.toggle("modal-open", open);
    document.body.classList.toggle("modal-open", open);
  },
  { immediate: true },
);

onMounted(async () => {
  window.addEventListener("keydown", closeTopModalOnEscape);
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
    maybeCommitWeekly();
  }, 60_000);
  maybeCommitWeekly();
});

onUnmounted(() => {
  qrGeneration += 1;
  window.removeEventListener("keydown", closeTopModalOnEscape);
  document.documentElement.classList.remove("modal-open");
  document.body.classList.remove("modal-open");
  if (weeklyDueTimer !== undefined) {
    window.clearInterval(weeklyDueTimer);
  }
});

function closeTopModalOnEscape(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) {
    return;
  }
  if (qrScannerOpen.value) {
    qrScannerOpen.value = false;
  } else if (qrImage.value) {
    closeQrCode();
  } else if (eventDialogOpen.value) {
    closeEventDialog();
  } else if (createDialogOpen.value) {
    createDialogOpen.value = false;
  } else if (importDialogOpen.value) {
    importDialogOpen.value = false;
  } else if (settingsOpen.value) {
    closeSettings();
  } else {
    return;
  }
  event.preventDefault();
}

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
  closeQrCode();
  qrScannerOpen.value = false;
  databaseEditorOpen.value = true;
  editingDatabaseId.value = null;
  databaseSelectionError.value = "";
  connectionError.value = "";
  encryptionError.value = "";
  encryptionNotice.value = "";
  connectionUrl.value = "";
  connectionToken.value = "";
  rememberToken.value = false;
  encryptionPassphrase.value = "";
  generatedPassphrase.value = "";
  rememberEncryptionKey.value = false;
  showPassphrase.value = false;
  storedEncryptionKeyAvailable.value = false;
}

function addGitHubDatabase(): void {
  prepareNewDatabase();
  void focusDatabaseEditor();
}

function editGitHubDatabase(database: GitHubDatabaseConfiguration): void {
  prepareNewDatabase();
  editingDatabaseId.value = database.id;
  connectionUrl.value = database.url;
  connectionToken.value =
    database.token ?? (editingActiveDatabase.value ? activeToken.value : "");
  rememberToken.value = Boolean(database.token);
  updateStoredEncryptionKeyStatus(database.id);
  rememberEncryptionKey.value = storedEncryptionKeyAvailable.value;
  void focusDatabaseEditor();
}

async function focusDatabaseEditor(): Promise<void> {
  await nextTick();
  document.getElementById("github-settings-title")?.scrollIntoView({
    behavior: "smooth",
    block: "start",
  });
}

function closeDatabaseEditor(): void {
  databaseEditorOpen.value = false;
  editingDatabaseId.value = null;
  qrScannerOpen.value = false;
  closeQrCode();
  connectionUrl.value = "";
  connectionToken.value = "";
  encryptionPassphrase.value = "";
  generatedPassphrase.value = "";
}

function updateStoredEncryptionKeyStatus(
  databaseId = activeEncryptionKeyId.value,
): void {
  try {
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(databaseId) !== null;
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
      throw new TypeError(
        "Enter or generate the database encryption passphrase.",
      );
    }

    const existing = configuration.value.databases.find(
      (database) => database.id === address.id,
    );
    if (editingDatabaseId.value && editingDatabaseId.value !== address.id) {
      throw new Error(
        "The repository URL of a saved database cannot be changed.",
      );
    }
    if (!editingDatabaseId.value && existing) {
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
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(address.id) !== null;
    closeSettings();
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
    throw new Error(
      "The configured GitHub repository is empty; it was not modified.",
    );
  }
  const preserveLocalTimezone = Boolean(
    database.committedTimezone &&
    targetStore.state.value?.timezone !== database.committedTimezone,
  );
  await targetStore.mergeRemoteSnapshot(remote.snapshot, preserveLocalTimezone);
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
    if (!databaseEditorOpen.value) {
      updateStoredEncryptionKeyStatus();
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
  remote: Pick<RemoteDatabaseRead, "commitSha" | "trackerFileIds" | "snapshot">,
): void {
  const updatedDatabase: GitHubDatabaseConfiguration = {
    ...database,
    lastRemoteSha: remote.commitSha,
    lastSyncedAt: new Date().toISOString(),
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
  return (
    state.value?.events.filter(
      (record) => record.event.trackerId === trackerId,
    ) ?? []
  );
}

function sessionFor(trackerId: string): TimerSession | undefined {
  return state.value?.timerSessions.find(
    (session) => session.trackerId === trackerId,
  );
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
  const tracker = state.value?.trackers.find(
    (item) => item.id === event.trackerId,
  );
  if (!tracker) {
    appError.value =
      "This event references a tracker that is not available locally.";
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
  closeDatabaseEditor();
  appError.value = "";
  notice.value = "";
  settingsError.value = "";
  databaseSelectionError.value = "";
  encryptionError.value = "";
  encryptionNotice.value = "";
  encryptionPassphrase.value = "";
  generatedPassphrase.value = "";
  rememberEncryptionKey.value = false;
  showPassphrase.value = false;
  timezoneInput.value = state.value?.timezone ?? "UTC";
  connectionError.value = "";
  try {
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(activeEncryptionKeyId.value) !== null;
  } catch (error) {
    encryptionError.value = getErrorMessage(error);
  }
  settingsOpen.value = true;
}

function closeSettings(): void {
  settingsOpen.value = false;
  closeDatabaseEditor();
}

function openImportDialog(): void {
  importError.value = "";
  closeSettings();
  importDialogOpen.value = true;
}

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
          token!,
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
    const document = createDataExport(state.value!, {
      remoteStatus,
      remoteSnapshot,
      remoteDetail,
      lastSuccessfulSyncAt:
        currentDatabase?.lastSyncedAt ?? currentDatabase?.lastCommitAt,
    });
    const timestamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      `daymark-export-${timestamp}.json`,
      JSON.stringify(document, null, 2),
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

function downloadTextFile(
  fileName: string,
  content: string,
  contentType: string,
): void {
  const url = URL.createObjectURL(new Blob([content], { type: contentType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function showDatabaseQr(): Promise<void> {
  qrError.value = "";
  const generation = ++qrGeneration;
  try {
    const stored = editingDatabaseId.value
      ? encryptionKeyStorage.get(editingDatabaseId.value)
      : null;
    const value = encodeDatabaseQr({
      url: connectionUrl.value,
      token: connectionToken.value,
      passphrase: encryptionPassphrase.value || stored?.passphrase || "",
    });
    if (
      !window.confirm(
        "This QR code contains your GitHub token and encryption passphrase. Anyone who scans or photographs it can access your database. Continue?",
      )
    ) {
      return;
    }
    const image = await QRCode.toDataURL(value, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 320,
    });
    if (generation === qrGeneration && databaseEditorOpen.value) {
      qrImage.value = image;
    }
  } catch (error) {
    if (generation === qrGeneration && databaseEditorOpen.value) {
      qrError.value = `Could not create the database QR code: ${getErrorMessage(error)}`;
    }
  }
}

function applyScannedDatabaseQr(value: string): void {
  qrScannerOpen.value = false;
  qrError.value = "";
  try {
    const credentials = decodeDatabaseQr(value);
    const address = parseGitHubRepositoryUrl(credentials.url);
    if (editingDatabaseId.value && editingDatabaseId.value !== address.id) {
      throw new Error(
        "This QR code belongs to a different repository. The saved URL cannot be changed.",
      );
    }
    if (
      !editingDatabaseId.value &&
      configuration.value.databases.some(
        (database) => database.id === address.id,
      )
    ) {
      throw new Error(
        "This repository is already configured. Edit it from the database list.",
      );
    }
    if (!editingDatabaseId.value) {
      connectionUrl.value = credentials.url;
    }
    connectionToken.value = credentials.token;
    encryptionPassphrase.value = credentials.passphrase;
    generatedPassphrase.value = "";
  } catch (error) {
    qrError.value = getErrorMessage(error);
  }
}

function closeQrCode(): void {
  qrGeneration += 1;
  qrImage.value = "";
  qrError.value = "";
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
  appError.value = "";
  try {
    if (action === "start") {
      await store.value.startTimer(trackerId);
    } else if (action === "pause") {
      await store.value.pauseTimer(trackerId);
    } else if (action === "resume") {
      await store.value.resumeTimer(trackerId);
    } else {
      await store.value.stopTimer(trackerId);
    }
  } catch (error) {
    appError.value = getErrorMessage(error);
  }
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
  if (
    !window.confirm(
      "Delete this pending event? It will be removed from the local working copy.",
    )
  ) {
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
    closeSettings();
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
    if (!editingDatabaseId.value) {
      throw new Error("Select a saved database before deleting its key.");
    }
    encryptionKeyStorage.delete(editingDatabaseId.value);
    storedEncryptionKeyAvailable.value = false;
    rememberEncryptionKey.value = false;
    if (editingActiveDatabase.value) {
      activeEncryptionContext.value = null;
    }
    encryptionPassphrase.value = "";
    generatedPassphrase.value = "";
    encryptionNotice.value =
      "Local encryption key deleted. Your local data was not modified.";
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
  return error instanceof Error
    ? error.message
    : "The operation could not be completed.";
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
      <div v-if="loading" class="loading-state" role="status">
        Opening your local tracker…
      </div>

      <section
        v-else-if="appError && !state"
        class="storage-error"
        role="alert"
      >
        <div class="empty-icon">!</div>
        <h1>Local data is unavailable</h1>
        <p>{{ appError }}</p>
        <p class="muted">
          Your data has not been overwritten. Check browser storage access and
          reload.
        </p>
      </section>

      <template v-else-if="state">
        <div v-if="appError && !settingsOpen" class="inline-alert" role="alert">
          <span>{{ appError }}</span>
          <button
            class="icon-button"
            type="button"
            aria-label="Dismiss error"
            @click="appError = ''"
          >
            ×
          </button>
        </div>
        <p v-if="notice && !settingsOpen" class="save-notice" role="status">
          {{ notice }}
        </p>

        <header class="page-heading">
          <div>
            <p class="eyebrow">
              {{ activeDatabaseConfiguration?.name ?? "Local database" }} ·
              {{ state.timezone }}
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
            <button
              v-if="activeView === 'tracking'"
              class="button button-primary desktop-add"
              type="button"
              :disabled="connectionBusy"
              @click="openCreateDialog"
            >
              <span aria-hidden="true">＋</span> Add tracker
            </button>
            <p v-if="weeklyCommitDue" class="weekly-due" role="status">
              {{
                connectionBusy
                  ? "Weekly commit is running."
                  : remoteConnectionReady
                    ? "Weekly commit is due."
                    : "Weekly commit is due; reconnect to sync."
              }}
            </p>
          </div>
        </header>

        <section v-if="activeView === 'tracking'" class="tracker-list">
          <div
            v-if="state.trackers.length === 0"
            class="empty-card welcome-card"
          >
            <span class="empty-icon">✳</span>
            <h2>Start with one small thing</h2>
            <p class="muted">
              Create a tracker for a moment, a timer, or a number you want to
              remember.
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

        <AnalysisView
          v-else
          :trackers="state.trackers"
          :events="state.events.map((record) => record.event)"
          :timezone="state.timezone"
        />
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
      <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
        <path d="M12 5v14M5 12h14" />
      </svg>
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

    <ImportDialog
      :open="importDialogOpen"
      :trackers="state?.trackers ?? []"
      :events="state?.events ?? []"
      :save-error="importError"
      :saving="importSaving"
      @cancel="importDialogOpen = false"
      @apply="applyImportedData"
    />

    <div
      v-if="settingsOpen && state"
      class="modal-backdrop"
      @click.self="closeSettings"
    >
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
          <button
            class="icon-button"
            type="button"
            aria-label="Close settings"
            @click="closeSettings"
          >
            ×
          </button>
        </header>
        <div v-if="appError" class="inline-alert" role="alert">
          <span>{{ appError }}</span>
          <button
            class="icon-button"
            type="button"
            aria-label="Dismiss error"
            @click="appError = ''"
          >
            ×
          </button>
        </div>
        <p v-if="notice" class="save-notice" role="status">{{ notice }}</p>
        <section
          class="database-settings"
          aria-labelledby="database-settings-title"
        >
          <div class="encryption-heading">
            <div>
              <p class="eyebrow">Data sources</p>
              <h3 id="database-settings-title">Databases</h3>
            </div>
            <span class="key-status">
              {{
                activeDatabaseConfiguration ? "GitHub database" : "Local only"
              }}
            </span>
          </div>
          <label class="database-switcher">
            <span>Database to use</span>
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
                {{ database.name }} ({{ database.owner }}/{{
                  database.repository
                }})
              </option>
            </select>
          </label>
          <p class="helper-text">
            Choose which database to use. Each GitHub repository is separate
            from Local only and keeps its own trackers and events.
          </p>
          <p v-if="databaseSelectionError" class="form-error" role="alert">
            {{ databaseSelectionError }}
          </p>
          <div class="database-list" aria-label="Saved GitHub databases">
            <p v-if="!configuration.databases.length" class="helper-text">
              No GitHub databases saved yet.
            </p>
            <button
              v-for="database in configuration.databases"
              :key="database.id"
              class="database-list-item"
              type="button"
              :disabled="connectionBusy"
              :aria-label="`Edit ${database.name} (${database.owner}/${database.repository})`"
              @click="editGitHubDatabase(database)"
            >
              <span>
                <strong>{{ database.name }}</strong>
                <small>{{ database.owner }}/{{ database.repository }}</small>
              </span>
              <span class="muted">Edit</span>
            </button>
          </div>
          <button
            class="button button-quiet"
            type="button"
            :disabled="connectionBusy"
            @click="addGitHubDatabase"
          >
            Add GitHub database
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
        </section>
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
            Local dates are interpreted in this timezone. Use a name such as
            Europe/Berlin or America/New_York.
          </p>
          <p v-if="settingsError" class="form-error" role="alert">
            {{ settingsError }}
          </p>
          <footer class="modal-actions">
            <button
              class="button button-quiet"
              type="button"
              @click="closeSettings"
            >
              Cancel
            </button>
            <button
              class="button button-primary"
              type="submit"
              :disabled="connectionBusy"
            >
              Save settings
            </button>
          </footer>
        </form>

        <section
          class="transfer-settings"
          aria-labelledby="transfer-settings-title"
        >
          <div>
            <p class="eyebrow">Data portability</p>
            <h3 id="transfer-settings-title">Export or import</h3>
          </div>
          <p class="helper-text">
            JSON exports are plaintext and include personal data. Import
            previews let you review and map records before saving.
          </p>
          <p v-if="exportError" class="form-error" role="alert">
            {{ exportError }}
          </p>
          <div class="transfer-actions">
            <button
              class="button button-quiet"
              type="button"
              :disabled="exportBusy || connectionBusy"
              @click="exportData"
            >
              {{ exportBusy ? "Preparing export…" : "Export JSON" }}
            </button>
            <button
              class="button button-quiet"
              type="button"
              :disabled="connectionBusy"
              @click="openImportDialog"
            >
              Import data
            </button>
          </div>
        </section>

        <div v-if="databaseEditorOpen">
          <section
            class="github-settings"
            aria-labelledby="github-settings-title"
          >
            <div class="encryption-heading">
              <div>
                <p class="eyebrow">Encrypted remote storage</p>
                <h3 id="github-settings-title">
                  {{
                    editingDatabaseId
                      ? "Edit GitHub database"
                      : "Add GitHub database"
                  }}
                </h3>
              </div>
              <button
                class="text-button"
                type="button"
                :disabled="connectionBusy"
                @click="closeDatabaseEditor"
              >
                Close editor
              </button>
            </div>
            <label>
              GitHub repository URL
              <input
                v-model="connectionUrl"
                :disabled="connectionBusy"
                :readonly="Boolean(editingDatabaseId)"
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
              <input
                v-model="rememberToken"
                type="checkbox"
                :disabled="connectionBusy"
              />
              <span>Remember this GitHub token on this device</span>
            </label>
            <p class="helper-text">
              Use a fine-grained token with Contents read/write access to this
              repository. Remembered credentials are readable by anyone with
              access to this browser profile; neither is uploaded to GitHub.
            </p>
            <p class="helper-text">
              {{
                editingDatabaseId
                  ? "Repository URLs cannot be changed. Add another database to use a different repository."
                  : "Connect a repository to add it to the database choices above. Adding one does not replace Local only."
              }}
            </p>
            <div class="qr-actions">
              <button
                class="button button-quiet"
                type="button"
                :disabled="connectionBusy"
                @click="qrScannerOpen = true"
              >
                Scan database QR
              </button>
              <button
                class="button button-quiet"
                type="button"
                :disabled="connectionBusy"
                @click="showDatabaseQr"
              >
                Show database QR
              </button>
            </div>
            <p v-if="qrError" class="form-error" role="alert">{{ qrError }}</p>
          </section>

          <section
            class="encryption-settings"
            aria-labelledby="encryption-settings-title"
          >
            <div class="encryption-heading">
              <div>
                <p class="eyebrow">At-rest repository protection</p>
                <h3 id="encryption-settings-title">Encryption key</h3>
              </div>
              <span
                class="key-status"
                :class="{
                  'key-active':
                    editingActiveDatabase && activeEncryptionContext,
                }"
              >
                {{
                  editingActiveDatabase && activeEncryptionContext
                    ? "Ready this session"
                    : storedEncryptionKeyAvailable
                      ? "Saved on this device"
                      : "Not configured"
                }}
              </span>
            </div>

            <p class="helper-text">
              A passphrase will protect encrypted GitHub files. More than 20
              characters is recommended; the generated key uses 32 random
              characters. The current local working copy stays in browser
              storage, and deleting a saved key does not erase it or change
              GitHub.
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
              <p>
                Save this passphrase somewhere safe. It cannot be recovered if
                lost.
              </p>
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
                :disabled="connectionBusy || storedEncryptionKeyAvailable"
              />
              <span
                >Remember this passphrase on this device for convenience</span
              >
            </label>
            <p class="helper-text">
              A locally remembered passphrase is readable by anyone with access
              to this browser profile. Use Delete locally stored key to remove a
              saved passphrase.
            </p>

            <p v-if="encryptionNotice" class="save-notice" role="status">
              {{ encryptionNotice }}
            </p>
            <div class="key-actions">
              <button
                v-if="editingActiveDatabase && storedEncryptionKeyAvailable"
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
                {{
                  connectionBusy
                    ? "Connecting…"
                    : editingDatabaseId
                      ? "Save and connect"
                      : "Connect or initialize"
                }}
              </button>
              <button
                v-if="storedEncryptionKeyAvailable && editingActiveDatabase"
                class="button button-quiet"
                type="button"
                :disabled="connectionBusy"
                @click="unlockSavedEncryptionKey"
              >
                Use saved key
              </button>
            </div>
            <p v-if="connectionError" class="form-error" role="alert">
              {{ connectionError }}
            </p>

            <div v-if="storedEncryptionKeyAvailable" class="delete-key-warning">
              <p>
                Deleting the locally stored encryption key may make the database
                inaccessible unless the key is available elsewhere.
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
            <p v-if="encryptionError" class="form-error" role="alert">
              {{ encryptionError }}
            </p>
          </section>
        </div>
      </section>
    </div>

    <div
      v-if="qrImage"
      class="modal-backdrop qr-backdrop"
      @click.self="closeQrCode"
    >
      <section
        class="modal-panel qr-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-title"
      >
        <header class="modal-header">
          <div>
            <p class="eyebrow">Device transfer</p>
            <h2 id="qr-title">Database connection</h2>
          </div>
          <button
            class="icon-button"
            type="button"
            aria-label="Close QR code"
            @click="closeQrCode"
          >
            ×
          </button>
        </header>
        <img
          class="qr-image"
          :src="qrImage"
          alt="QR code containing the repository URL, GitHub token, and encryption passphrase"
        />
        <p class="qr-warning" role="alert">
          Anyone who scans or photographs this code can use your GitHub token
          and encryption passphrase to access your database. The code is not
          uploaded or saved by Daymark.
        </p>
        <footer class="modal-actions">
          <button
            class="button button-quiet"
            type="button"
            @click="closeQrCode"
          >
            Close
          </button>
        </footer>
      </section>
    </div>
    <DatabaseQrScanner
      v-if="qrScannerOpen"
      @scanned="applyScannedDatabaseQr"
      @cancel="qrScannerOpen = false"
    />

    <footer class="app-footer">
      <span>Private by design</span>
      <span>Local data · {{ state?.timezone ?? "…" }}</span>
    </footer>
  </div>
</template>
