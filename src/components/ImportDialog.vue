<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  createNumericEvent,
  createTimestampEvent,
  createTimerangeEvent,
} from "../services/events";
import {
  parseJsonImport,
  parsePlainTextImport,
  sameEvent,
  type JsonImportEvent,
  type JsonImportTracker,
  type PlainTextEventDraft,
} from "../services/dataTransfer";
import { createId } from "../utils/ids";
import { createTracker, sameTrackerMetadata } from "../services/trackers";
import type { Event } from "../types/event";
import type { LocalEventRecord } from "../types/localDatabase";
import type {
  NumericAggregation,
  Tracker,
  TrackerType,
} from "../types/tracker";

type ImportMode = "json" | "text";
type JsonEventAction =
  | "add"
  | "skip"
  | "keep"
  | "new-id"
  | "cancel"
  | "unresolved";

interface JsonTrackerChoice extends JsonImportTracker {
  targetId: string;
  originalIdAvailable: boolean;
}

interface JsonEventChoice extends JsonImportEvent {
  action: JsonEventAction;
  note: string;
  conflict: boolean;
  conflictingEvent?: Event;
  conflictingEventStatus?: "pending" | "committed";
  conflictingEventSource?: string;
}

interface TextTrackerMapping {
  label: string;
  targetId: string;
  newType: TrackerType | "";
  aggregation: NumericAggregation | "";
  unit: string;
}

const props = defineProps<{
  open: boolean;
  trackers: readonly Tracker[];
  events: readonly LocalEventRecord[];
  saveError: string;
  saving: boolean;
}>();

const emit = defineEmits<{
  cancel: [];
  apply: [trackers: Tracker[], events: Event[]];
}>();

const mode = ref<ImportMode>("json");
const input = ref("");
const fileName = ref("");
const parseError = ref("");
const previewReady = ref(false);
const jsonIssues = ref<string[]>([]);
const jsonTrackerChoices = ref<JsonTrackerChoice[]>([]);
const jsonEventChoices = ref<JsonEventChoice[]>([]);
const plainRows = ref<PlainTextEventDraft[]>([]);
const plainMappings = ref<TextTrackerMapping[]>([]);
const selectedPlainRows = ref<boolean[]>([]);

watch(
  () => props.open,
  (open) => {
    if (open) {
      reset();
    }
  },
);

const localEventRecordById = computed(
  () => new Map(props.events.map((record) => [record.event.id, record])),
);
const trackerTypeById = computed(
  () => new Map(props.trackers.map((tracker) => [tracker.id, tracker.type])),
);
const plainMappingByLabel = computed(
  () => new Map(plainMappings.value.map((mapping) => [mapping.label, mapping])),
);
const validPlainIndexes = computed(() =>
  plainRows.value.flatMap((row, index) =>
    !row.issue && row.type && row.label ? [index] : [],
  ),
);
const localEventKeysByTracker = computed(() => {
  const keys = new Map<string, Set<string>>();
  for (const { event } of props.events) {
    const key = getEventKey(event);
    if (key === undefined) {
      continue;
    }
    const trackerKeys = keys.get(event.trackerId) ?? new Set<string>();
    trackerKeys.add(key);
    keys.set(event.trackerId, trackerKeys);
  }
  return keys;
});
const plainRowStatuses = computed(() => {
  const seenDrafts = new Set<string>();
  return plainRows.value.map((row) => {
    if (row.issue) {
      return { message: row.issue, invalid: true };
    }
    const mapping = plainMappingByLabel.value.get(row.label);
    const mappingError = mapping ? getPlainMappingError(row, mapping) : "";
    const valid = Boolean(row.type && row.label);
    const draftKey = valid ? getDraftKey(row) : undefined;
    const identity = mapping ? getPlainTargetIdentity(row.label, mapping) : "";
    const draftIdentityKey =
      draftKey !== undefined && identity
        ? `${identity}\u0000${draftKey}`
        : undefined;
    const repeated =
      draftIdentityKey !== undefined && seenDrafts.has(draftIdentityKey);
    if (draftIdentityKey !== undefined) {
      seenDrafts.add(draftIdentityKey);
    }

    if (!mapping || !mapping.targetId) {
      return {
        message: `Map “${row.label}” to a tracker.`,
        invalid: Boolean(mapping),
      };
    }
    if (mappingError) {
      return { message: mappingError, invalid: true };
    }
    const duplicate =
      repeated ||
      (draftKey !== undefined &&
        Boolean(
          localEventKeysByTracker.value.get(mapping.targetId)?.has(draftKey),
        ));
    return {
      message: duplicate
        ? "Possible duplicate; plain-text events remain selectable because repeated events may be intentional."
        : "Ready to import as pending.",
      invalid: false,
    };
  });
});
const unresolvedJsonTrackers = computed(() =>
  jsonTrackerChoices.value.some((choice) => !choice.targetId),
);
const unresolvedJsonEvents = computed(() =>
  jsonEventChoices.value.some((choice) => choice.action === "unresolved"),
);
const unresolvedTextRows = computed(() =>
  validPlainIndexes.value.some((index) => {
    const row = plainRows.value[index];
    const mapping = plainMappingByLabel.value.get(row.label);
    return !mapping || Boolean(getPlainMappingError(row, mapping));
  }),
);
const acceptedJsonEvents = computed(() =>
  jsonEventChoices.value.some(
    (choice) => choice.action === "add" || choice.action === "new-id",
  ),
);
const acceptedTextEvents = computed(() =>
  validPlainIndexes.value.some((index) => selectedPlainRows.value[index]),
);
const canApply = computed(() => {
  if (!previewReady.value || props.saving) {
    return false;
  }
  if (mode.value === "json") {
    return (
      !unresolvedJsonTrackers.value &&
      !unresolvedJsonEvents.value &&
      (acceptedJsonEvents.value || jsonTrackerChoices.value.length > 0)
    );
  }
  return acceptedTextEvents.value && !unresolvedTextRows.value;
});

function reset(): void {
  mode.value = "json";
  input.value = "";
  fileName.value = "";
  parseError.value = "";
  previewReady.value = false;
  jsonIssues.value = [];
  jsonTrackerChoices.value = [];
  jsonEventChoices.value = [];
  plainRows.value = [];
  plainMappings.value = [];
  selectedPlainRows.value = [];
}

async function handleFileChange(event: globalThis.Event): Promise<void> {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.files?.[0]) {
    return;
  }
  const file = target.files[0];
  try {
    input.value = await file.text();
    fileName.value = file.name;
    mode.value = file.name.toLowerCase().endsWith(".json") ? "json" : "text";
    previewReady.value = false;
    parseError.value = "";
  } catch (error) {
    parseError.value = `Could not read the selected file: ${errorMessage(error)}`;
  }
}

function createPreview(): void {
  parseError.value = "";
  previewReady.value = false;
  jsonIssues.value = [];
  jsonTrackerChoices.value = [];
  jsonEventChoices.value = [];
  plainRows.value = [];
  plainMappings.value = [];
  selectedPlainRows.value = [];

  if (!input.value.trim()) {
    parseError.value =
      "Choose a file or paste data before reviewing the import.";
    return;
  }

  try {
    if (mode.value === "json") {
      const draft = parseJsonImport(input.value);
      jsonIssues.value = draft.issues;
      jsonTrackerChoices.value = draft.trackers.map((item) => {
        const existing = props.trackers.find(
          (tracker) => tracker.id === item.tracker.id,
        );
        const targetId = existing
          ? sameTrackerMetadata(existing, item.tracker)
            ? existing.id
            : ""
          : "__import__";
        return { ...item, targetId, originalIdAvailable: !existing };
      });

      const seenIncoming = new Map<string, Event>();
      jsonEventChoices.value = draft.events.map((item) => {
        const localRecord = localEventRecordById.value.get(item.event.id);
        const local = localRecord?.event;
        const previouslyImported = seenIncoming.get(item.event.id);
        seenIncoming.set(item.event.id, item.event);
        if (local && sameEvent(local, item.event)) {
          return {
            ...item,
            action: "skip",
            note: "Identical event already exists; it will be skipped.",
            conflict: false,
          };
        }
        if (previouslyImported && sameEvent(previouslyImported, item.event)) {
          return {
            ...item,
            action: "skip",
            note: "Duplicate event in the import; it will be skipped.",
            conflict: false,
          };
        }
        if (local || previouslyImported) {
          return {
            ...item,
            action: "unresolved",
            note: "This event ID has different contents.",
            conflict: true,
            conflictingEvent: local ?? previouslyImported,
            conflictingEventStatus:
              localRecord?.status ??
              draft.events.find((event) => event.event === previouslyImported)
                ?.syncStatus,
            conflictingEventSource: local
              ? "Existing local event"
              : "Earlier imported event",
          };
        }
        return { ...item, action: "add", note: "", conflict: false };
      });
    } else {
      plainRows.value = parsePlainTextImport(input.value);
      plainMappings.value = Array.from(
        new Set(plainRows.value.map((row) => row.label).filter(Boolean)),
        (label) => ({
          label,
          targetId: "",
          newType: "",
          aggregation: "",
          unit: "",
        }),
      );
      selectedPlainRows.value = plainRows.value.map((row) => !row.issue);
    }
    previewReady.value = true;
  } catch (error) {
    parseError.value = errorMessage(error);
  }
}

function getPlainMappingError(
  row: PlainTextEventDraft,
  mapping: TextTrackerMapping,
): string {
  if (!mapping.targetId) {
    return "Choose an existing tracker or explicitly create one.";
  }
  let trackerType: TrackerType | "";
  if (mapping.targetId === "__create__") {
    trackerType = mapping.newType;
    if (!trackerType) {
      return "Choose a type for the new tracker.";
    }
    if (trackerType === "numeric" && !mapping.aggregation) {
      return "Choose an aggregation mode for the numeric tracker.";
    }
  } else {
    trackerType = trackerTypeById.value.get(mapping.targetId) ?? "";
  }
  return trackerType === row.type
    ? ""
    : `This ${row.type ?? "unknown"} event does not match the selected tracker type.`;
}

function getPlainTargetIdentity(
  label: string,
  mapping: TextTrackerMapping,
): string {
  return mapping.targetId === "__create__" ? `new:${label}` : mapping.targetId;
}

function getDraftKey(row: PlainTextEventDraft): string | undefined {
  return getContentKey(row.type, row.timestamp, row.value, row.start, row.end);
}

function getEventKey(event: Event): string | undefined {
  if (event.type === "timestamp") {
    return getContentKey(event.type, event.timestamp);
  }
  if (event.type === "numeric") {
    return getContentKey(event.type, event.timestamp, event.value);
  }
  return event.segments.length === 1
    ? getContentKey(
        event.type,
        undefined,
        undefined,
        event.segments[0].start,
        event.segments[0].end,
      )
    : undefined;
}

function getContentKey(
  type: Event["type"] | undefined,
  timestamp?: string,
  value?: number,
  start?: string,
  end?: string,
): string | undefined {
  switch (type) {
    case "timestamp":
      return `timestamp|${timestamp}`;
    case "numeric":
      return `numeric|${timestamp}|${value}`;
    case "timerange":
      return `timerange|${start}|${end}`;
    default:
      return undefined;
  }
}

function formatEventContents(event: Event | undefined): string {
  if (!event) {
    return "Event details unavailable.";
  }
  if (event.type === "timestamp") {
    return event.timestamp;
  }
  if (event.type === "numeric") {
    return `${event.value} at ${event.timestamp}`;
  }
  return event.segments
    .map((segment) => `${segment.start} – ${segment.end}`)
    .join("; ");
}

function countJsonActions(action: JsonEventAction): number {
  return jsonEventChoices.value.filter((choice) => choice.action === action)
    .length;
}

function applyImport(): void {
  if (!canApply.value) {
    return;
  }
  try {
    const result =
      mode.value === "json" ? buildJsonImport() : buildPlainTextImport();
    emit("apply", result.trackers, result.events);
  } catch (error) {
    parseError.value = errorMessage(error);
  }
}

function buildJsonImport(): { trackers: Tracker[]; events: Event[] } {
  const trackersToAdd: Tracker[] = [];
  const trackerIdMap = new Map<string, string>();
  const pendingNewIds = new Set<string>();

  for (const choice of jsonTrackerChoices.value) {
    if (choice.targetId === "__import__") {
      trackerIdMap.set(choice.tracker.id, choice.tracker.id);
      trackersToAdd.push(choice.tracker);
      continue;
    }
    if (choice.targetId === "__new__") {
      const newId = createId();
      trackerIdMap.set(choice.tracker.id, newId);
      pendingNewIds.add(newId);
      trackersToAdd.push({ ...choice.tracker, id: newId });
      continue;
    }
    if (choice.targetId) {
      const target = props.trackers.find(
        (tracker) => tracker.id === choice.targetId,
      );
      if (!target || target.type !== choice.tracker.type) {
        throw new Error(
          `Tracker mapping for “${choice.tracker.label}” is no longer valid.`,
        );
      }
      trackerIdMap.set(choice.tracker.id, target.id);
    }
  }

  const importedEvents: Event[] = [];
  for (const choice of jsonEventChoices.value) {
    if (choice.action !== "add" && choice.action !== "new-id") {
      continue;
    }
    const targetTrackerId = trackerIdMap.get(choice.event.trackerId);
    if (!targetTrackerId) {
      throw new Error(
        `Tracker mapping for event ${choice.event.id} is unresolved.`,
      );
    }
    importedEvents.push({
      ...choice.event,
      trackerId: targetTrackerId,
      ...(choice.action === "new-id" ? { id: createId(), revision: 1 } : {}),
    });
  }

  for (const trackerId of pendingNewIds) {
    if (!trackersToAdd.some((tracker) => tracker.id === trackerId)) {
      throw new Error("An imported tracker mapping could not be completed.");
    }
  }
  return { trackers: trackersToAdd, events: importedEvents };
}

function buildPlainTextImport(): { trackers: Tracker[]; events: Event[] } {
  const trackersToAdd: Tracker[] = [];
  const trackerIdByLabel = new Map<string, string>();
  const importedEvents: Event[] = [];

  for (const index of validPlainIndexes.value) {
    if (!selectedPlainRows.value[index]) {
      continue;
    }
    const row = plainRows.value[index];
    const mapping = plainMappingByLabel.value.get(row.label);
    if (!mapping) {
      throw new Error(`Tracker mapping for “${row.label}” is missing.`);
    }
    const mappingError = getPlainMappingError(row, mapping);
    if (mappingError) {
      throw new Error(mappingError);
    }

    let trackerId = trackerIdByLabel.get(row.label);
    if (!trackerId) {
      if (mapping.targetId === "__create__") {
        const definition =
          mapping.newType === "numeric"
            ? {
                type: "numeric" as const,
                label: row.label,
                aggregation: mapping.aggregation as NumericAggregation,
                ...(mapping.unit.trim() ? { unit: mapping.unit.trim() } : {}),
              }
            : {
                type: mapping.newType as Exclude<TrackerType, "numeric">,
                label: row.label,
              };
        const tracker = createTracker(definition);
        trackerId = tracker.id;
        trackersToAdd.push(tracker);
      } else {
        trackerId = mapping.targetId;
      }
      trackerIdByLabel.set(row.label, trackerId);
    }

    if (row.type === "timestamp" && row.timestamp) {
      importedEvents.push(createTimestampEvent(trackerId, row.timestamp));
    } else if (
      row.type === "numeric" &&
      row.timestamp &&
      row.value !== undefined
    ) {
      importedEvents.push(
        createNumericEvent(trackerId, row.value, row.timestamp),
      );
    } else if (row.type === "timerange" && row.start && row.end) {
      importedEvents.push(
        createTimerangeEvent(trackerId, [{ start: row.start, end: row.end }]),
      );
    }
  }
  return { trackers: trackersToAdd, events: importedEvents };
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "The import could not be completed.";
}
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('cancel')">
    <section
      class="modal-panel import-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-title"
    >
      <header class="modal-header">
        <div>
          <p class="eyebrow">Data portability</p>
          <h2 id="import-title">Import data</h2>
        </div>
        <button
          class="icon-button"
          type="button"
          aria-label="Close import"
          @click="emit('cancel')"
        >
          ×
        </button>
      </header>

      <p class="helper-text">
        Imports are validated before changes are saved. Confirmed records are
        pending and will not sync automatically.
      </p>
      <p v-if="saveError" class="form-error" role="alert">{{ saveError }}</p>

      <div class="import-source-controls">
        <label class="analysis-control">
          <span>Format</span>
          <select
            v-model="mode"
            aria-label="Import format"
            @change="previewReady = false"
          >
            <option value="json">Daymark JSON export</option>
            <option value="text">Plain text events</option>
          </select>
        </label>
        <label class="analysis-control">
          <span>Choose a file</span>
          <input
            type="file"
            :accept="
              mode === 'json' ? '.json,application/json' : '.txt,text/plain'
            "
            aria-label="Select import file"
            @change="handleFileChange"
          />
        </label>
      </div>
      <p v-if="fileName" class="muted import-filename">
        Selected: {{ fileName }}
      </p>
      <label class="import-input-label">
        <span>{{
          mode === "json" ? "JSON export content" : "One event per line"
        }}</span>
        <textarea
          v-model="input"
          rows="6"
          aria-label="Import content"
          :placeholder="
            mode === 'json'
              ? 'Choose a JSON file or paste its contents'
              : 'Medication 2026-12-01T08:00:00Z'
          "
          @input="previewReady = false"
        ></textarea>
      </label>
      <p v-if="parseError" class="form-error" role="alert">{{ parseError }}</p>
      <button class="button button-quiet" type="button" @click="createPreview">
        Review import
      </button>

      <section v-if="previewReady" class="import-preview" aria-live="polite">
        <h3>Preview</h3>
        <ul
          v-if="jsonIssues.length"
          class="import-issues"
          aria-label="Invalid records"
        >
          <li v-for="(issue, index) in jsonIssues" :key="index">{{ issue }}</li>
        </ul>

        <template v-if="mode === 'json'">
          <section
            v-if="jsonTrackerChoices.length"
            class="import-preview-section"
          >
            <h4>Trackers</h4>
            <div
              v-for="choice in jsonTrackerChoices"
              :key="choice.tracker.id"
              class="import-choice"
            >
              <span>
                {{ choice.tracker.label }} · {{ choice.tracker.type }}
                <small>Tracker ID {{ choice.tracker.id }}</small>
              </span>
              <select
                v-model="choice.targetId"
                :aria-label="`Map imported tracker ${choice.tracker.label}`"
              >
                <option value="">Choose how to import</option>
                <option v-if="choice.originalIdAvailable" value="__import__">
                  Import with original ID
                </option>
                <option value="__new__">Import with a new ID</option>
                <option
                  v-for="tracker in trackers.filter(
                    (item) => item.type === choice.tracker.type,
                  )"
                  :key="tracker.id"
                  :value="tracker.id"
                >
                  Use existing: {{ tracker.label }}
                </option>
              </select>
            </div>
          </section>

          <section
            v-if="jsonEventChoices.length"
            class="import-preview-section"
          >
            <h4>Events</h4>
            <div
              v-for="choice in jsonEventChoices"
              :key="`${choice.event.id}-${choice.row}`"
              class="import-choice"
            >
              <span>
                {{ choice.trackerLabel }} · {{ choice.event.type }} ·
                {{ choice.event.id }}
                <small>{{
                  choice.note ||
                  `Revision ${choice.event.revision}; source status ${choice.syncStatus}.`
                }}</small>
              </span>
              <div v-if="choice.conflict" class="import-event-conflict">
                <p>
                  <strong
                    >Incoming, revision {{ choice.event.revision }}:</strong
                  >
                  {{ formatEventContents(choice.event) }}
                </p>
                <p>
                  <strong>
                    {{ choice.conflictingEventSource }}, revision
                    {{ choice.conflictingEvent?.revision }}
                    <template v-if="choice.conflictingEventStatus">
                      ({{ choice.conflictingEventStatus }}) </template
                    >:
                  </strong>
                  {{ formatEventContents(choice.conflictingEvent) }}
                </p>
              </div>
              <select
                v-if="choice.conflict"
                v-model="choice.action"
                :aria-label="`Resolve event conflict ${choice.event.id}`"
              >
                <option value="unresolved">Choose conflict action</option>
                <option value="keep">Keep existing event</option>
                <option value="new-id">Import incoming with a new ID</option>
                <option value="cancel">Cancel this record</option>
              </select>
              <select
                v-else
                v-model="choice.action"
                :aria-label="`Choose import action for event ${choice.event.id}`"
              >
                <option value="add">Import as pending</option>
                <option value="skip">Skip this event</option>
              </select>
            </div>
          </section>
          <p
            v-if="!jsonTrackerChoices.length && !jsonEventChoices.length"
            class="muted"
          >
            No valid records were found. Review the issues above.
          </p>
          <p
            v-if="countJsonActions('add') + countJsonActions('new-id') > 0"
            class="count-pill"
          >
            {{ countJsonActions("add") + countJsonActions("new-id") }} events
            will be added pending.
          </p>
        </template>

        <template v-else>
          <section v-if="plainMappings.length" class="import-preview-section">
            <h4>Map event names</h4>
            <div
              v-for="mapping in plainMappings"
              :key="mapping.label"
              class="import-choice"
            >
              <strong>{{ mapping.label }}</strong>
              <select
                v-model="mapping.targetId"
                :aria-label="`Map plain-text label ${mapping.label}`"
              >
                <option value="">Choose a tracker</option>
                <option value="__create__">Create a new tracker…</option>
                <option
                  v-for="tracker in trackers"
                  :key="tracker.id"
                  :value="tracker.id"
                >
                  {{ tracker.label }} · {{ tracker.type }}
                </option>
              </select>
              <template v-if="mapping.targetId === '__create__'">
                <select
                  v-model="mapping.newType"
                  :aria-label="`Type for new tracker ${mapping.label}`"
                >
                  <option value="">Choose tracker type</option>
                  <option value="timestamp">Timestamp</option>
                  <option value="timerange">Timerange</option>
                  <option value="numeric">Numeric</option>
                </select>
                <select
                  v-if="mapping.newType === 'numeric'"
                  v-model="mapping.aggregation"
                  :aria-label="`Aggregation for new tracker ${mapping.label}`"
                >
                  <option value="">Choose aggregation</option>
                  <option value="sum">Sum</option>
                  <option value="average">Average</option>
                  <option value="minimum">Minimum</option>
                  <option value="maximum">Maximum</option>
                  <option value="count">Count</option>
                  <option value="latest">Latest</option>
                </select>
                <input
                  v-if="mapping.newType === 'numeric'"
                  v-model="mapping.unit"
                  :aria-label="`Optional unit for new tracker ${mapping.label}`"
                  placeholder="Optional unit"
                />
              </template>
            </div>
          </section>

          <section class="import-preview-section">
            <h4>Events</h4>
            <div
              v-for="(row, index) in plainRows"
              :key="row.row"
              class="import-choice"
            >
              <label class="import-row-toggle">
                <input
                  v-model="selectedPlainRows[index]"
                  type="checkbox"
                  :disabled="Boolean(row.issue)"
                  :aria-label="`Import line ${row.row}`"
                />
                <span
                  >Line {{ row.row }} · {{ row.label || "Invalid event" }}</span
                >
              </label>
              <span
                class="import-row-message"
                :class="{
                  'import-row-invalid': plainRowStatuses[index].invalid,
                }"
              >
                {{ plainRowStatuses[index].message }}
              </span>
            </div>
            <p v-if="plainRows.length === 0" class="muted">
              No event rows were found.
            </p>
          </section>
        </template>
      </section>

      <footer class="modal-actions">
        <button
          class="button button-quiet"
          type="button"
          @click="emit('cancel')"
        >
          Cancel
        </button>
        <button
          class="button button-primary"
          type="button"
          :disabled="!canApply || saving"
          @click="applyImport"
        >
          {{ saving ? "Saving…" : "Import as pending" }}
        </button>
      </footer>
    </section>
  </div>
</template>
