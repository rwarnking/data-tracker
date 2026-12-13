<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import type { Event } from "../types/event";
import type { HourFormat, LocalEventRecord } from "../types/localDatabase";
import type { TimerSession } from "../services/timerSession";
import type { Tracker } from "../types/tracker";
import { formatInTimeZone } from "../utils/dates";

const props = withDefaults(
  defineProps<{
    tracker: Tracker;
    timezone: string;
    hourFormat?: HourFormat;
    events: LocalEventRecord[];
    session?: TimerSession;
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  track: [value?: number];
  timer: [action: "start" | "pause" | "resume" | "stop"];
  manual: [];
}>();

const numericValue = ref<string | number>("");
const clock = ref(Date.now());
const trackingHighlight = ref(false);
let clockInterval: ReturnType<typeof setInterval> | undefined;
let highlightTimeout: ReturnType<typeof setTimeout> | undefined;

const lastEvent = computed(
  () =>
    [...props.events].sort(
      (left, right) => eventTime(right.event) - eventTime(left.event),
    )[0]?.event,
);

const elapsedMilliseconds = computed(() => {
  clock.value;
  const session = props.session;
  if (!session) {
    return 0;
  }
  const completed = session.segments.reduce(
    (total, segment) =>
      total + Date.parse(segment.end) - Date.parse(segment.start),
    0,
  );
  return session.activeSegmentStart
    ? completed +
        Math.max(0, clock.value - Date.parse(session.activeSegmentStart))
    : completed;
});

const timerText = computed(() => formatDuration(elapsedMilliseconds.value));

const timerHistory = computed(() => {
  const session = props.session;
  const entries: {
    action: "Started" | "Paused" | "Resumed";
    timestamp: string;
  }[] = [];
  if (!session) {
    return entries;
  }
  session.segments.forEach((segment, index) => {
    entries.push({
      action: index === 0 ? "Started" : "Resumed",
      timestamp: segment.start,
    });
    entries.push({ action: "Paused", timestamp: segment.end });
  });
  if (session.activeSegmentStart) {
    entries.push({
      action: session.segments.length ? "Resumed" : "Started",
      timestamp: session.activeSegmentStart,
    });
  }
  return entries;
});

const canTrackNumeric = computed(() => {
  const raw = String(numericValue.value);
  return raw.trim().length > 0 && Number.isFinite(Number(raw));
});

onMounted(() => {
  clockInterval = setInterval(() => {
    clock.value = Date.now();
  }, 1000);
});

onUnmounted(() => {
  if (clockInterval) {
    clearInterval(clockInterval);
  }
  if (highlightTimeout) {
    clearTimeout(highlightTimeout);
  }
});

function track(): void {
  if (props.tracker.type === "numeric" && !canTrackNumeric.value) {
    return;
  }
  trackingHighlight.value = true;
  clearTimeout(highlightTimeout);
  highlightTimeout = setTimeout(() => {
    trackingHighlight.value = false;
  }, 50);
  if (props.tracker.type === "numeric") {
    emit("track", Number(numericValue.value));
  } else {
    emit("track");
  }
}

function eventTime(event: Event): number {
  return event.type === "timerange"
    ? Date.parse(event.segments[event.segments.length - 1].end)
    : Date.parse(event.timestamp);
}

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function timeAgo(timestamp: number): string {
  const elapsedSeconds = Math.max(
    0,
    Math.floor((clock.value - timestamp) / 1000),
  );
  if (elapsedSeconds < 60) {
    return "just now";
  }
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
</script>

<template>
  <article
    class="tracker-card"
    :class="{
      'tracker-card-running':
        tracker.type === 'timerange' && session?.activeSegmentStart,
      'tracker-card-highlight': trackingHighlight,
    }"
  >
    <header
      class="tracker-card-header"
      :class="{ 'timestamp-header': tracker.type === 'timestamp' }"
    >
      <h2>{{ tracker.label }}</h2>
      <button
        v-if="tracker.type === 'timestamp'"
        class="button button-primary"
        type="button"
        :disabled="disabled"
        @click="track"
      >
        Track now
      </button>
      <details class="tracker-menu">
        <summary aria-label="Tracker menu">⋮</summary>
        <div class="tracker-menu-panel">
          <button type="button" :disabled="disabled" @click="emit('manual')">
            Add event manually
          </button>
        </div>
      </details>
    </header>

    <template v-if="tracker.type === 'timerange'">
      <div v-if="timerHistory.length" class="muted timer-history">
        <p v-for="(entry, index) in timerHistory" :key="index">
          {{ entry.action }}:
          {{
            formatInTimeZone(entry.timestamp, timezone, "medium", hourFormat)
          }}
        </p>
      </div>
      <div class="timer-row" :class="{ 'timer-row-idle': !session }">
        <div
          class="timer-display"
          :style="{ '--timer-font-scale': Math.min(1, 8 / timerText.length) }"
          aria-live="off"
        >
          {{ timerText }}
        </div>
        <div class="timer-actions">
          <template v-if="!session">
            <button
              class="button button-primary timer-primary"
              type="button"
              :disabled="disabled"
              @click="emit('timer', 'start')"
            >
              Start
            </button>
          </template>
          <template v-else-if="session.activeSegmentStart">
            <button
              class="button button-primary timer-primary"
              type="button"
              :disabled="disabled"
              @click="emit('timer', 'pause')"
            >
              Pause
            </button>
            <button
              class="button button-danger"
              type="button"
              :disabled="disabled"
              @click="emit('timer', 'stop')"
            >
              Stop
            </button>
          </template>
          <template v-else>
            <button
              class="button button-primary timer-primary"
              type="button"
              :disabled="disabled"
              @click="emit('timer', 'resume')"
            >
              Resume
            </button>
            <button
              class="button button-danger"
              type="button"
              :disabled="disabled"
              @click="emit('timer', 'stop')"
            >
              Stop
            </button>
          </template>
        </div>
      </div>
    </template>

    <template v-else-if="tracker.type === 'numeric'">
      <div class="numeric-row">
        <input
          v-model="numericValue"
          type="number"
          step="any"
          inputmode="decimal"
          :disabled="disabled"
          :aria-label="`Value for ${tracker.label}`"
        />
        <span v-if="tracker.unit" class="numeric-unit muted">{{
          tracker.unit
        }}</span>
        <button
          class="button button-primary"
          type="button"
          :disabled="disabled || !canTrackNumeric"
          @click="track"
        >
          Track now
        </button>
      </div>
    </template>

    <p v-if="lastEvent" class="last-tracked">
      <span class="muted"
        >Last<span class="last-tracked-suffix"> tracked</span></span
      >
      <span>
        {{
          formatInTimeZone(
            new Date(eventTime(lastEvent)).toISOString(),
            timezone,
            "short",
            hourFormat,
          )
        }}<template v-if="lastEvent.type === 'timerange'">
          +
          {{
            formatDuration(
              lastEvent.segments.reduce(
                (total, segment) =>
                  total + Date.parse(segment.end) - Date.parse(segment.start),
                0,
              ),
            )
          }}</template
        >
      </span>
      <span class="muted">{{ timeAgo(eventTime(lastEvent)) }}</span>
    </p>
    <p v-else class="last-tracked muted">Nothing tracked yet</p>
  </article>
</template>
