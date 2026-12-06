<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from "vue";
import EventDialog from "./components/EventDialog.vue";
import EventHistory from "./components/EventHistory.vue";
import TrackerCard from "./components/TrackerCard.vue";
import TrackerCreateDialog from "./components/TrackerCreateDialog.vue";
import { IndexedDbLocalDatabaseStorage } from "./services/localDatabaseStorage";
import { LocalDatabaseStore } from "./stores/localDatabaseStore";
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

const store = new LocalDatabaseStore(new IndexedDbLocalDatabaseStorage());
const encryptionKeyStorage = new LocalStorageEncryptionKeyStorage();
const localDatabaseKeyId = "local-database";
const state = store.state;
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
const selectedTracker = ref<Tracker | null>(null);
const editingEvent = ref<Event | null>(null);
const timezoneInput = ref("");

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
    await store.initialize();
    timezoneInput.value = state.value?.timezone ?? "UTC";
    try {
      storedEncryptionKeyAvailable.value =
        encryptionKeyStorage.get(localDatabaseKeyId) !== null;
    } catch (error) {
      encryptionError.value = getErrorMessage(error);
    }
  } catch (error) {
    appError.value = getErrorMessage(error);
  } finally {
    loading.value = false;
  }
});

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
  try {
    storedEncryptionKeyAvailable.value =
      encryptionKeyStorage.get(localDatabaseKeyId) !== null;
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
    await store.addTracker(definition);
    createDialogOpen.value = false;
    notice.value = "Tracker saved locally.";
  });
}

async function trackNow(trackerId: string, value?: number): Promise<void> {
  await runSafely(async () => {
    await store.trackNow(trackerId, value);
    notice.value = "Event saved locally and pending sync.";
  });
}

async function handleTimerAction(
  trackerId: string,
  action: "start" | "pause" | "resume" | "stop",
): Promise<void> {
  await runSafely(async () => {
    if (action === "start") {
      await store.startTimer(trackerId);
    } else if (action === "pause") {
      await store.pauseTimer(trackerId);
    } else if (action === "resume") {
      await store.resumeTimer(trackerId);
    } else {
      await store.stopTimer(trackerId);
    }
    notice.value =
      action === "stop"
        ? "Timer stopped. Event saved locally and pending sync."
        : "Timer state saved locally.";
  });
}

async function saveCreatedEvent(event: Event): Promise<void> {
  await runSafely(async () => {
    await store.addEvent(event);
    closeEventDialog();
    notice.value = "Event saved locally and pending sync.";
  });
}

async function saveEventEdit(payload: {
  eventId: string;
  update: LocalEventUpdate;
}): Promise<void> {
  await runSafely(async () => {
    await store.editEvent(payload.eventId, payload.update);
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
    await store.deleteEvent(eventId);
    notice.value = "Pending event deleted locally.";
  });
}

async function saveTimezone(): Promise<void> {
  settingsError.value = "";
  try {
    await store.setTimezone(timezoneInput.value.trim());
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
    const stored = encryptionKeyStorage.get(localDatabaseKeyId);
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
      encryptionKeyStorage.save(localDatabaseKeyId, {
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
    const stored = encryptionKeyStorage.get(localDatabaseKeyId);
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
    encryptionKeyStorage.delete(localDatabaseKeyId);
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
            <p class="eyebrow">{{ state.timezone }} · Saved on this device</p>
            <h1>{{ pageTitle }}</h1>
            <p class="muted page-subtitle">
              Local changes stay available offline and remain pending until GitHub sync is added.
            </p>
          </div>
          <button
            v-if="activeView === 'tracking'"
            class="button button-primary desktop-add"
            type="button"
            @click="openCreateDialog"
          >
            <span aria-hidden="true">＋</span> Add tracker
          </button>
        </header>

        <section v-if="activeView === 'tracking'" class="tracker-list">
          <div v-if="state.trackers.length === 0" class="empty-card welcome-card">
            <span class="empty-icon">✳</span>
            <h2>Start with one small thing</h2>
            <p class="muted">
              Create a tracker for a moment, a timer, or a number you want to remember.
            </p>
            <button class="button button-primary" type="button" @click="openCreateDialog">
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
      @click="openCreateDialog"
    >
      +
    </button>

    <TrackerCreateDialog
      :open="createDialogOpen"
      :save-error="appError"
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
            <input v-model="timezoneInput" required placeholder="Europe/Berlin" />
          </label>
          <p class="helper-text">
            Local dates are interpreted in this timezone. Use a name such as Europe/Berlin or America/New_York.
          </p>
          <p v-if="settingsError" class="form-error" role="alert">{{ settingsError }}</p>
          <footer class="modal-actions">
            <button class="button button-quiet" type="button" @click="settingsOpen = false">Cancel</button>
            <button class="button button-primary" type="submit">Save settings</button>
          </footer>
        </form>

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
                  :type="showPassphrase ? 'text' : 'password'"
                  autocomplete="new-password"
                  placeholder="Enter a passphrase"
                />
                <button
                  class="text-button"
                  type="button"
                  @click="showPassphrase = !showPassphrase"
                >
                  {{ showPassphrase ? "Hide" : "Show" }}
                </button>
              </div>
            </label>
            <button class="button button-quiet" type="button" @click="generatePassphrase">
              Generate secure key
            </button>
          </div>

          <div v-if="generatedPassphrase" class="generated-key" role="status">
            <p>Save this passphrase somewhere safe. It cannot be recovered if lost.</p>
            <code>{{ generatedPassphrase }}</code>
            <button class="text-button" type="button" @click="copyGeneratedPassphrase">
              Copy passphrase
            </button>
          </div>

          <label class="remember-key">
            <input v-model="rememberEncryptionKey" type="checkbox" />
            <span>Remember this passphrase on this device for convenience</span>
          </label>
          <p class="helper-text">
            A locally remembered passphrase is readable by anyone with access to this browser profile.
          </p>

          <p v-if="encryptionNotice" class="save-notice" role="status">
            {{ encryptionNotice }}
          </p>
          <div class="key-actions">
            <button class="button button-primary" type="button" @click="useEncryptionKey">
              Use key for this session
            </button>
            <button
              v-if="storedEncryptionKeyAvailable"
              class="button button-quiet"
              type="button"
              @click="unlockSavedEncryptionKey"
            >
              Use saved key
            </button>
          </div>

          <div v-if="storedEncryptionKeyAvailable" class="delete-key-warning">
            <p>
              Deleting the locally stored encryption key may make the database inaccessible unless the key is available elsewhere.
            </p>
            <button class="text-button text-danger" type="button" @click="deleteSavedEncryptionKey">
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
