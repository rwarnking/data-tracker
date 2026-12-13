<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import type { Event } from "../types/event";
import type {
  LocalActivityEntry,
  LocalEventRecord,
  HourFormat,
} from "../types/localDatabase";
import type { Tracker } from "../types/tracker";
import { formatDuration } from "../services/analysis";
import { formatInTimeZone } from "../utils/dates";

const props = withDefaults(
  defineProps<{
    events: LocalEventRecord[];
    trackers: readonly Tracker[];
    activity: LocalActivityEntry[];
    timezone: string;
    hourFormat?: HourFormat;
    trackerId?: string;
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  edit: [event: Event];
  delete: [eventId: string];
}>();

const openMenu = ref<HTMLDetailsElement>();
const detailRecord = ref<LocalEventRecord | null>(null);
const detailDialog = ref<HTMLDialogElement>();
const historySection = ref<HTMLElement>();
const historyTable = ref<HTMLTableElement>();
const showPendingLabel = ref(false);
let sizeObserver: ResizeObserver | undefined;
const menuPosition = ref({ top: "0px", right: "0px" });
function closeMenu(): void {
  if (openMenu.value) openMenu.value.open = false;
  openMenu.value = undefined;
}
function positionMenu(event: globalThis.Event): void {
  const menu = event.target;
  if (!(menu instanceof HTMLDetailsElement) || !menu.open) return;
  if (openMenu.value && openMenu.value !== menu) openMenu.value.open = false;
  openMenu.value = menu;
  const bounds = menu.getBoundingClientRect();
  const height =
    menu.querySelector<HTMLElement>(".tracker-menu-panel")?.offsetHeight ?? 0;
  menuPosition.value = {
    top: `${bounds.bottom + 5 + height > window.innerHeight ? Math.max(0, bounds.top - height - 5) : bounds.bottom + 5}px`,
    right: `${Math.max(0, window.innerWidth - bounds.right)}px`,
  };
}
async function showDetails(record: LocalEventRecord): Promise<void> {
  detailRecord.value = record;
  closeMenu();
  await nextTick();
  if (!detailDialog.value)
    throw new Error("Event details dialog is unavailable.");
  detailDialog.value.showModal();
}
onMounted(() => {
  window.addEventListener("scroll", closeMenu, true);
  window.addEventListener("resize", closeMenu);
  window.addEventListener("resize", updatePendingLabel);
  if (typeof ResizeObserver !== "undefined" && historySection.value) {
    sizeObserver = new ResizeObserver(updatePendingLabel);
    sizeObserver.observe(historySection.value);
  }
  void nextTick(updatePendingLabel);
  if (document.fonts) void document.fonts.ready.then(updatePendingLabel);
});
onUnmounted(() => {
  window.removeEventListener("scroll", closeMenu, true);
  window.removeEventListener("resize", closeMenu);
  window.removeEventListener("resize", updatePendingLabel);
  sizeObserver?.disconnect();
});

const sortedEvents = computed(() =>
  props.events
    .filter(
      (record) =>
        !props.trackerId || record.event.trackerId === props.trackerId,
    )
    .sort((left, right) => eventTime(right.event) - eventTime(left.event)),
);

const sortedActivity = computed(() =>
  props.activity
    .filter(
      (entry) => !props.trackerId || entry.event.trackerId === props.trackerId,
    )
    .sort(
      (left, right) =>
        Date.parse(right.recordedAt) - Date.parse(left.recordedAt),
    ),
);

watch(
  [
    sortedEvents,
    () => props.trackers,
    () => props.timezone,
    () => props.hourFormat,
  ],
  () => {
    void nextTick(updatePendingLabel);
  },
  { flush: "post" },
);

function updatePendingLabel(): void {
  const table = historyTable.value;
  if (
    !table ||
    !table.clientWidth ||
    !sortedEvents.value.some((record) => record.status === "pending")
  ) {
    showPendingLabel.value = false;
    return;
  }

  // The text status column is 58px wider than the dot column.
  const extraWidth = showPendingLabel.value ? 0 : 58;
  showPendingLabel.value = Array.from(
    table.querySelectorAll<HTMLTableRowElement>("tbody tr"),
  ).every((row) => {
    const cells = row.querySelectorAll<HTMLElement>(".history-cell-text");
    if (cells.length !== 3) return false;
    return Array.from(cells).every((cell, index) => {
      const content = cell.querySelector<HTMLElement>(
        index === 1 ? ".history-wide-label" : ".history-cell-content",
      );
      return (
        !!content &&
        content.getBoundingClientRect().width <=
          cell.clientWidth - (index === 0 ? extraWidth : 0)
      );
    });
  });
}

const trackersById = computed(
  () => new Map(props.trackers.map((tracker) => [tracker.id, tracker])),
);

function trackerFor(event: Event): Tracker | undefined {
  return trackersById.value.get(event.trackerId);
}

function eventTime(event: Event): number {
  return event.type === "timerange"
    ? Date.parse(event.segments[0].start)
    : Date.parse(event.timestamp);
}

function formatEventTime(event: Event): string {
  return formatInTimeZone(
    new Date(eventTime(event)).toISOString(),
    props.timezone,
    "short",
    props.hourFormat,
  );
}

function formatShortDate(event: Event): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "short",
    timeZone: props.timezone,
  }).format(new Date(eventTime(event)));
}

function describeEvent(event: Event): string {
  if (event.type === "timestamp") {
    return formatInTimeZone(
      event.timestamp,
      props.timezone,
      "short",
      props.hourFormat,
    );
  }
  if (event.type === "numeric") {
    const tracker = trackerFor(event);
    const unit = tracker?.type === "numeric" ? tracker.unit : undefined;
    return `${event.value}${unit ? ` ${unit}` : ""} · ${formatInTimeZone(event.timestamp, props.timezone, "short", props.hourFormat)}`;
  }
  const duration = event.segments.reduce(
    (total, segment) =>
      total + Date.parse(segment.end) - Date.parse(segment.start),
    0,
  );
  return `${formatDuration(duration)} · ${event.segments.length} active segment${event.segments.length === 1 ? "" : "s"}`;
}

function describeValue(event: Event): string {
  if (event.type === "timestamp") return "—";
  if (event.type === "numeric") {
    const tracker = trackerFor(event);
    return `${event.value}${tracker?.type === "numeric" && tracker.unit ? ` ${tracker.unit}` : ""}`;
  }
  return formatDuration(
    event.segments.reduce(
      (total, segment) =>
        total + Date.parse(segment.end) - Date.parse(segment.start),
      0,
    ),
  );
}
</script>

<template>
  <section ref="historySection" class="history-section">
    <header class="section-heading">
      <div>
        <p class="eyebrow">Your local data</p>
        <h2>Event history</h2>
      </div>
      <span class="count-pill"
        >{{ sortedEvents.length }}
        {{ sortedEvents.length === 1 ? "event" : "events" }}</span
      >
    </header>

    <div v-if="sortedEvents.length" class="history-table-wrapper">
      <table
        ref="historyTable"
        class="history-table"
        :class="{ 'history-show-pending': showPendingLabel }"
      >
        <colgroup>
          <col />
          <col class="history-date-column" />
          <col class="history-value-column" />
          <col class="history-status-column" />
          <col class="history-actions-column" />
        </colgroup>
        <thead>
          <tr>
            <th>Label</th>
            <th>
              <span class="history-wide-label">Start date</span
              ><span class="history-short-label">Date</span>
            </th>
            <th>
              <span class="history-wide-label">Duration / value</span
              ><span class="history-short-label">Value</span>
            </th>
            <th><span class="visually-hidden">Status</span></th>
            <th><span class="visually-hidden">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="record in sortedEvents"
            :key="record.event.id"
            class="history-row"
          >
            <td>
              <strong
                class="history-cell-text"
                :title="trackerFor(record.event)?.label ?? 'Unknown tracker'"
                ><span class="history-cell-content">{{
                  trackerFor(record.event)?.label ?? "Unknown tracker"
                }}</span></strong
              >
            </td>
            <td>
              <time
                class="history-cell-text"
                :datetime="new Date(eventTime(record.event)).toISOString()"
                :title="formatEventTime(record.event)"
                :aria-label="formatEventTime(record.event)"
              >
                <span class="history-cell-content"
                  ><span class="history-wide-label">{{
                    formatEventTime(record.event)
                  }}</span>
                  <span class="history-short-label" aria-hidden="true">{{
                    formatShortDate(record.event)
                  }}</span></span
                >
              </time>
            </td>
            <td>
              <span
                class="history-cell-text"
                :title="describeValue(record.event)"
                ><span class="history-cell-content">{{
                  describeValue(record.event)
                }}</span></span
              >
            </td>
            <td>
              <span
                v-if="record.status === 'pending'"
                class="history-pending-status"
                role="img"
                aria-label="Pending sync"
                title="Pending sync"
                ><span
                  v-if="showPendingLabel"
                  class="status-pill status-pending"
                  aria-hidden="true"
                  >Pending</span
                ><span
                  v-else
                  class="history-pending-dot"
                  aria-hidden="true"
                ></span
              ></span>
              <span v-else class="visually-hidden">Committed</span>
            </td>
            <td>
              <details class="tracker-menu history-menu" @toggle="positionMenu">
                <summary
                  :aria-label="`Actions for ${trackerFor(record.event)?.label ?? 'event'}`"
                >
                  ⋮
                </summary>
                <div class="tracker-menu-panel" :style="menuPosition">
                  <button type="button" @click="showDetails(record)">
                    View details
                  </button>
                  <button
                    type="button"
                    :disabled="disabled || record.status !== 'pending'"
                    :aria-label="`Edit ${trackerFor(record.event)?.label ?? 'event'}`"
                    @click="
                      emit('edit', record.event);
                      closeMenu();
                    "
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    :disabled="disabled || record.status !== 'pending'"
                    :aria-label="`Delete ${trackerFor(record.event)?.label ?? 'event'}`"
                    @click="
                      emit('delete', record.event.id);
                      closeMenu();
                    "
                  >
                    Delete
                  </button>
                </div>
              </details>
            </td>
          </tr>
        </tbody>
      </table>
      <p
        v-if="
          !showPendingLabel &&
          sortedEvents.some((record) => record.status === 'pending')
        "
        class="history-status-legend"
      >
        <span class="history-pending-dot" aria-hidden="true"></span> Pending
        sync
      </p>
    </div>
    <div v-else class="empty-card">
      <span class="empty-icon">◷</span>
      <strong>{{
        trackerId ? "No events for this tracker" : "No events yet"
      }}</strong>
      <p class="muted">
        {{
          trackerId
            ? "Choose another tracker or record an event."
            : "Tracked events will appear here, saved on this device."
        }}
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
          formatInTimeZone(entry.recordedAt, timezone, "short", hourFormat)
        }}</time>
      </article>
    </section>

    <dialog
      ref="detailDialog"
      class="modal-panel history-detail-dialog"
      aria-labelledby="history-details-title"
      @close="detailRecord = null"
      @keydown.esc.stop.prevent="detailDialog?.close()"
    >
      <template v-if="detailRecord">
        <header class="modal-header">
          <h2 id="history-details-title">Event details</h2>
          <button
            class="icon-button"
            type="button"
            aria-label="Close event details"
            @click="detailDialog?.close()"
          >
            ×
          </button>
        </header>
        <dl class="history-details-list">
          <dt>Label</dt>
          <dd>
            {{ trackerFor(detailRecord.event)?.label ?? "Unknown tracker" }}
          </dd>
          <dt>Start date</dt>
          <dd>{{ formatEventTime(detailRecord.event) }}</dd>
          <dt>Duration / value</dt>
          <dd>{{ describeValue(detailRecord.event) }}</dd>
          <dt>Status</dt>
          <dd>
            {{
              detailRecord.status === "pending" ? "Pending sync" : "Committed"
            }}
          </dd>
        </dl>
      </template>
    </dialog>
  </section>
</template>
