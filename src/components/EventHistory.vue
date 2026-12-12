<script setup lang="ts">
import { computed } from "vue";
import type { Event } from "../types/event";
import type {
  LocalActivityEntry,
  LocalEventRecord,
} from "../types/localDatabase";
import type { Tracker } from "../types/tracker";
import { formatInTimeZone } from "../utils/dates";

const props = withDefaults(
  defineProps<{
    events: LocalEventRecord[];
    trackers: Tracker[];
    activity: LocalActivityEntry[];
    timezone: string;
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  edit: [event: Event];
  delete: [eventId: string];
}>();

const sortedEvents = computed(() =>
  [...props.events].sort(
    (left, right) => eventTime(right.event) - eventTime(left.event),
  ),
);

const sortedActivity = computed(() =>
  [...props.activity].sort(
    (left, right) => Date.parse(right.recordedAt) - Date.parse(left.recordedAt),
  ),
);

const trackersById = computed(
  () => new Map(props.trackers.map((tracker) => [tracker.id, tracker])),
);

function trackerFor(event: Event): Tracker | undefined {
  return trackersById.value.get(event.trackerId);
}

function eventTime(event: Event): number {
  return event.type === "timerange"
    ? Date.parse(event.segments[event.segments.length - 1].end)
    : Date.parse(event.timestamp);
}

function describeEvent(event: Event): string {
  if (event.type === "timestamp") {
    return formatInTimeZone(event.timestamp, props.timezone);
  }
  if (event.type === "numeric") {
    const tracker = trackerFor(event);
    const unit = tracker?.type === "numeric" ? tracker.unit : undefined;
    return `${event.value}${unit ? ` ${unit}` : ""} · ${formatInTimeZone(event.timestamp, props.timezone)}`;
  }
  const duration = event.segments.reduce(
    (total, segment) =>
      total + Date.parse(segment.end) - Date.parse(segment.start),
    0,
  );
  return `${formatDuration(duration)} · ${event.segments.length} active segment${event.segments.length === 1 ? "" : "s"}`;
}

function formatDuration(milliseconds: number): string {
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}
</script>

<template>
  <section class="history-section">
    <header class="section-heading">
      <div>
        <p class="eyebrow">Your local data</p>
        <h2>Event history</h2>
      </div>
      <span class="count-pill">{{ events.length }} events</span>
    </header>

    <div v-if="sortedEvents.length" class="history-list">
      <article
        v-for="record in sortedEvents"
        :key="record.event.id"
        class="history-row"
      >
        <div
          class="history-marker"
          :class="`marker-${record.event.type}`"
        ></div>
        <div class="history-content">
          <strong>{{
            trackerFor(record.event)?.label ?? "Unknown tracker"
          }}</strong>
          <span class="muted">{{ describeEvent(record.event) }}</span>
        </div>
        <span class="status-pill" :class="`status-${record.status}`">
          {{ record.status === "pending" ? "Pending sync" : "Committed" }}
        </span>
        <div v-if="record.status === 'pending'" class="history-actions">
          <button
            class="text-button"
            type="button"
            :disabled="disabled"
            :aria-label="`Edit ${trackerFor(record.event)?.label ?? 'event'}`"
            @click="emit('edit', record.event)"
          >
            Edit
          </button>
          <button
            class="text-button text-danger"
            type="button"
            :disabled="disabled"
            :aria-label="`Delete ${trackerFor(record.event)?.label ?? 'event'}`"
            @click="emit('delete', record.event.id)"
          >
            Delete
          </button>
        </div>
      </article>
    </div>
    <div v-else class="empty-card">
      <span class="empty-icon">◷</span>
      <strong>No events yet</strong>
      <p class="muted">
        Tracked events will appear here, saved on this device.
      </p>
    </div>

    <section v-if="sortedActivity.length" class="activity-section">
      <h3>Local changes</h3>
      <article
        v-for="entry in sortedActivity"
        :key="entry.id"
        class="activity-row"
      >
        <span class="activity-action">{{ entry.action }}</span>
        <span>
          {{ trackerFor(entry.event)?.label ?? "Unknown tracker" }} ·
          {{ describeEvent(entry.event) }}
        </span>
        <time class="muted">{{
          formatInTimeZone(entry.recordedAt, timezone)
        }}</time>
      </article>
    </section>
  </section>
</template>
