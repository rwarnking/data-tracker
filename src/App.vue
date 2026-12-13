<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import AnalysisView from "./components/AnalysisView.vue";
import ImportDialog from "./components/ImportDialog.vue";
import EventDialog from "./components/EventDialog.vue";
import TrackerCard from "./components/TrackerCard.vue";
import TrackerCreateDialog from "./components/TrackerCreateDialog.vue";
import DatabaseQrScanner from "./components/DatabaseQrScanner.vue";
import QrCodeDialog from "./components/QrCodeDialog.vue";
import DatabaseListSettings from "./components/settings/DatabaseListSettings.vue";
import GitHubConnectionSettings from "./components/settings/GitHubConnectionSettings.vue";
import EncryptionKeySettings from "./components/settings/EncryptionKeySettings.vue";
import { useDatabaseConnections } from "./composables/useDatabaseConnections";
import { useDataTransfer } from "./composables/useDataTransfer";
import type { Event } from "./types/event";
import type { HourFormat, LocalEventUpdate } from "./types/localDatabase";
import type { NewTracker, Tracker } from "./types/tracker";
import type { TimerSession } from "./services/timerSession";
import { getErrorMessage } from "./utils/errors";
import "./style.css";

type View = "tracking" | "history";

const activeView = ref<View>("tracking");
const loading = ref(true);
const appError = ref("");
const notice = ref("");
const createDialogOpen = ref(false);
const eventDialogOpen = ref(false);
const settingsOpen = ref(false);
const settingsError = ref("");
const selectedTracker = ref<Tracker | null>(null);
const editingEvent = ref<Event | null>(null);
const timezoneInput = ref("");
const hourFormatInput = ref<HourFormat>("system");
let noticeTimeout: ReturnType<typeof setTimeout> | undefined;

const {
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
} = useDatabaseConnections({
  appError,
  notice,
  loading,
  settingsOpen,
  timezoneInput,
  closeSettings,
});
watch(store, (activeStore) => {
  hourFormatInput.value = activeStore.state.value?.hourFormat ?? "system";
});
const {
  databaseEditorOpen,
  editingDatabaseId,
  editingActiveDatabase,
  connectionUrl,
  connectionToken,
  rememberToken,
  connectionError,
  encryptionError,
  encryptionNotice,
  encryptionPassphrase,
  generatedPassphrase,
  showPassphrase,
  rememberEncryptionKey,
  storedEncryptionKeyAvailable,
  qrImage,
  qrError,
  qrScannerOpen,
  closeDatabaseEditor,
  generatePassphrase,
  copyGeneratedPassphrase,
  showDatabaseQr,
  applyScannedDatabaseQr,
  closeQrCode,
} = editor;
const {
  importDialogOpen,
  importError,
  importSaving,
  exportBusy,
  exportError,
  exportData,
  applyImportedData,
} = useDataTransfer({
  store,
  notice,
  activeDatabaseConfiguration,
  activeToken,
  activeEncryptionContext,
  saveRemoteBaseline,
});

const hasModalOpen = computed(
  () =>
    createDialogOpen.value ||
    eventDialogOpen.value ||
    settingsOpen.value ||
    importDialogOpen.value ||
    Boolean(qrImage.value) ||
    qrScannerOpen.value,
);

const pageTitle = computed(() => {
  if (activeView.value === "history") {
    return "Event history";
  }
  return "Your trackers";
});

watch(
  hasModalOpen,
  (open) => {
    document.documentElement.classList.toggle("modal-open", open);
    document.body.classList.toggle("modal-open", open);
  },
  { immediate: true },
);

watch(
  notice,
  (message) => {
    clearTimeout(noticeTimeout);
    if (message) {
      noticeTimeout = setTimeout(() => {
        notice.value = "";
      }, 4000);
    }
  },
  { flush: "sync" },
);

onMounted(() => {
  window.addEventListener("keydown", closeTopModalOnEscape);
});

onUnmounted(() => {
  clearTimeout(noticeTimeout);
  window.removeEventListener("keydown", closeTopModalOnEscape);
  document.documentElement.classList.remove("modal-open");
  document.body.classList.remove("modal-open");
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
  appError.value = "";
  notice.value = "";
  settingsError.value = "";
  prepareSettings();
  timezoneInput.value = state.value?.timezone ?? "UTC";
  hourFormatInput.value = state.value?.hourFormat ?? "system";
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
      notice.value = "Event saved locally and pending sync.";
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
    await store.value.setTimezone(
      timezoneInput.value.trim(),
      hourFormatInput.value,
    );
    closeSettings();
    notice.value = "Settings saved locally.";
  } catch (error) {
    settingsError.value = getErrorMessage(error);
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
            :hour-format="state.hourFormat"
            :events="eventsFor(tracker.id)"
            :session="sessionFor(tracker.id)"
            :disabled="connectionBusy"
            @track="(value) => trackNow(tracker.id, value)"
            @timer="(action) => handleTimerAction(tracker.id, action)"
            @manual="openManualEntry(tracker)"
          />
        </section>

        <AnalysisView
          v-else
          :trackers="state.trackers"
          :records="state.events"
          :activity="state.activity"
          :timezone="state.timezone"
          :hour-format="state.hourFormat"
          :disabled="connectionBusy"
          @edit="openEditEvent"
          @delete="deleteEvent"
        />
      </template>
    </main>

    <p v-if="notice" class="save-notice toast" role="status">{{ notice }}</p>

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
        <DatabaseListSettings
          :databases="configuration.databases"
          :active-database-id="configuration.activeDatabaseId"
          :active-database="activeDatabaseConfiguration"
          :busy="connectionBusy"
          :has-pending-changes="hasPendingChanges"
          :selection-error="databaseSelectionError"
          @select="selectDatabase"
          @edit="editDatabase"
          @add="addDatabase"
          @commit="commitNow"
        />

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
          <label>
            Clock format
            <select v-model="hourFormatInput" :disabled="connectionBusy">
              <option value="system">System default</option>
              <option value="12">12-hour</option>
              <option value="24">24-hour</option>
            </select>
          </label>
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
          <GitHubConnectionSettings
            v-model:url="connectionUrl"
            v-model:token="connectionToken"
            v-model:remember-token="rememberToken"
            :busy="connectionBusy"
            :editing="Boolean(editingDatabaseId)"
            :qr-error="qrError"
            @close="closeDatabaseEditor"
            @scan="qrScannerOpen = true"
            @show-qr="showDatabaseQr"
          />
          <EncryptionKeySettings
            v-model:passphrase="encryptionPassphrase"
            v-model:show-passphrase="showPassphrase"
            v-model:remember-key="rememberEncryptionKey"
            :busy="connectionBusy"
            :editing="Boolean(editingDatabaseId)"
            :editing-active="editingActiveDatabase"
            :key-ready="Boolean(activeEncryptionContext)"
            :stored-key-available="storedEncryptionKeyAvailable"
            :generated-passphrase="generatedPassphrase"
            :notice="encryptionNotice"
            :error="encryptionError"
            :connection-error="connectionError"
            @generate="generatePassphrase"
            @copy="copyGeneratedPassphrase"
            @use-key="activateEncryptionKey"
            @connect="connectDatabase"
            @unlock-saved="unlockSavedEncryptionKey"
            @delete-key="deleteSavedEncryptionKey"
          />
        </div>
      </section>
    </div>

    <QrCodeDialog v-if="qrImage" :image="qrImage" @close="closeQrCode" />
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
