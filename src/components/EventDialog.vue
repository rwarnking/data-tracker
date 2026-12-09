<script setup lang="ts">
import { ref, watch } from "vue";
import type { Event, TimerSegment } from "../types/event";
import type { Tracker } from "../types/tracker";
import type { LocalEventUpdate } from "../types/localDatabase";
import {
  createNumericEvent,
  createTimestampEvent,
  createTimerangeEvent,
} from "../services/events";
import { getZonedDateTimeParts, localDateTimeToUtc } from "../utils/dates";

interface LocalFields {
  date: string;
  time: string;
}

interface SegmentFields {
  start: LocalFields;
  end: LocalFields;
}

const props = withDefaults(
  defineProps<{
    open: boolean;
    tracker: Tracker;
    timezone: string;
    event?: Event;
    saveError?: string;
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  cancel: [];
  create: [event: Event];
  edit: [payload: { eventId: string; update: LocalEventUpdate }];
}>();

const timestamp = ref<LocalFields>(currentLocalFields());
const numericValue = ref<string | number>("");
const segments = ref<SegmentFields[]>([]);
const disambiguation = ref<"earlier" | "later" | "reject">("reject");
const error = ref("");

watch(
  () => [props.open, props.event?.id, props.timezone] as const,
  ([open]) => {
    if (open) {
      resetForm();
    }
  },
  { immediate: true },
);

function resetForm(): void {
  const now = currentLocalFields();
  timestamp.value = now;
  numericValue.value = "";
  segments.value = [];
  disambiguation.value = "reject";
  error.value = "";

  if (props.event?.type === "timestamp") {
    timestamp.value = localFields(props.event.timestamp);
  } else if (props.event?.type === "numeric") {
    timestamp.value = localFields(props.event.timestamp);
    numericValue.value = String(props.event.value);
  } else if (props.event?.type === "timerange") {
    segments.value = props.event.segments.map((segment) => ({
      start: localFields(segment.start),
      end: localFields(segment.end),
    }));
  } else if (props.tracker.type === "timerange") {
    const start = new Date();
    const end = new Date(start.getTime() + 60 * 60 * 1000);
    segments.value = [
      {
        start: localFields(start.toISOString()),
        end: localFields(end.toISOString()),
      },
    ];
  }
}

function currentLocalFields(): LocalFields {
  return localFields(new Date().toISOString());
}

function localFields(instant: string): LocalFields {
  const parts = getZonedDateTimeParts(instant, props.timezone);
  const date = `${String(parts.year).padStart(4, "0")}-${pad(parts.month)}-${pad(parts.day)}`;
  const milliseconds = String(new Date(instant).getUTCMilliseconds()).padStart(
    3,
    "0",
  );
  return {
    date,
    time: `${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}.${milliseconds}`,
  };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function appendSegment(): void {
  const start = new Date();
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  segments.value.push({
    start: localFields(start.toISOString()),
    end: localFields(end.toISOString()),
  });
}

function asUtc(fields: LocalFields): string {
  if (!fields.date || !fields.time) {
    throw new TypeError("Enter both a date and a time.");
  }
  return localDateTimeToUtc(`${fields.date}T${fields.time}`, props.timezone, {
    disambiguation: disambiguation.value,
  });
}

function submit(): void {
  error.value = "";
  try {
    if (props.tracker.type === "timestamp") {
      const update = {
        type: "timestamp" as const,
        timestamp: asUtc(timestamp.value),
      };
      if (props.event) {
        emit("edit", { eventId: props.event.id, update });
      } else {
        emit(
          "create",
          createTimestampEvent(props.tracker.id, update.timestamp),
        );
      }
      return;
    }

    if (props.tracker.type === "numeric") {
      const rawValue = String(numericValue.value);
      const value = Number(rawValue);
      if (!rawValue.trim() || !Number.isFinite(value)) {
        throw new TypeError("Enter a valid number.");
      }
      const update = {
        type: "numeric" as const,
        timestamp: asUtc(timestamp.value),
        value,
      };
      if (props.event) {
        emit("edit", { eventId: props.event.id, update });
      } else {
        emit(
          "create",
          createNumericEvent(props.tracker.id, value, update.timestamp),
        );
      }
      return;
    }

    const parsedSegments: TimerSegment[] = segments.value.map((segment) => ({
      start: asUtc(segment.start),
      end: asUtc(segment.end),
    }));
    if (props.event) {
      emit("edit", {
        eventId: props.event.id,
        update: { type: "timerange", segments: parsedSegments },
      });
    } else {
      emit("create", createTimerangeEvent(props.tracker.id, parsedSegments));
    }
  } catch (cause) {
    error.value =
      cause instanceof Error ? cause.message : "The event could not be saved.";
  }
}
</script>

<template>
  <div v-if="open" class="modal-backdrop" @click.self="emit('cancel')">
    <section
      class="modal-panel event-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="event-dialog-title"
    >
      <header class="modal-header">
        <div>
          <p class="eyebrow">
            {{ event ? "Edit pending event" : "Manual entry" }}
          </p>
          <h2 id="event-dialog-title">{{ tracker.label }}</h2>
          <p class="muted">Times are interpreted in {{ timezone }}.</p>
        </div>
        <button
          class="icon-button"
          type="button"
          aria-label="Close"
          @click="emit('cancel')"
        >
          ×
        </button>
      </header>

      <form class="form-stack" @submit.prevent="submit">
        <template v-if="tracker.type !== 'timerange'">
          <div class="field-row">
            <label>
              Date
              <input v-model="timestamp.date" type="date" required />
            </label>
            <label>
              Time
              <input
                v-model="timestamp.time"
                type="time"
                step="0.001"
                required
              />
            </label>
          </div>
        </template>

        <label v-if="tracker.type === 'numeric'">
          Value
          <span v-if="tracker.unit" class="optional">({{ tracker.unit }})</span>
          <input v-model="numericValue" type="number" step="any" required />
        </label>

        <template v-if="tracker.type === 'timerange'">
          <fieldset
            v-for="(segment, index) in segments"
            :key="index"
            class="segment-fields"
          >
            <legend>Active segment {{ index + 1 }}</legend>
            <div class="field-row">
              <label>
                Start date
                <input v-model="segment.start.date" type="date" required />
              </label>
              <label>
                Start time
                <input
                  v-model="segment.start.time"
                  type="time"
                  step="0.001"
                  required
                />
              </label>
            </div>
            <div class="field-row">
              <label>
                End date
                <input v-model="segment.end.date" type="date" required />
              </label>
              <label>
                End time
                <input
                  v-model="segment.end.time"
                  type="time"
                  step="0.001"
                  required
                />
              </label>
            </div>
            <button
              v-if="segments.length > 1"
              class="text-button remove-segment"
              type="button"
              @click="segments.splice(index, 1)"
            >
              Remove segment
            </button>
          </fieldset>
          <button
            class="button button-quiet"
            type="button"
            :disabled="disabled"
            @click="appendSegment"
          >
            + Add active segment
          </button>
          <p class="helper-text">
            Separate segments represent pauses. Enter end dates explicitly for
            sessions crossing midnight.
          </p>
        </template>

        <label>
          Repeated local time
          <select v-model="disambiguation">
            <option value="reject">Ask me if this time occurs twice</option>
            <option value="earlier">Use the earlier occurrence</option>
            <option value="later">Use the later occurrence</option>
          </select>
        </label>

        <p v-if="error || saveError" class="form-error" role="alert">
          {{ error || saveError }}
        </p>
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
            type="submit"
            :disabled="disabled"
          >
            {{ event ? "Save changes" : "Save locally" }}
          </button>
        </footer>
      </form>
    </section>
  </div>
</template>
