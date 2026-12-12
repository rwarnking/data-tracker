<script setup lang="ts">
import { scaleLinear } from "d3-scale";
import { computed, ref, watch } from "vue";
import {
  addCalendarDays,
  aggregateEvents,
  formatAnalysisValue,
  formatCalendarDateLabel,
  formatDuration,
  getEventTimestamp,
  getMonthlyHeatmap,
  type AnalysisBucket,
  type AnalysisGranularity,
  type HeatmapCell,
} from "../services/analysis";
import { createBarChartSvg, createHeatmapSvg } from "../services/analysisSvg";
import type { Event } from "../types/event";
import type { Tracker } from "../types/tracker";
import { formatInTimeZone, getZonedCalendarDate } from "../utils/dates";

const props = defineProps<{
  trackers: readonly Tracker[];
  events: readonly Event[];
  timezone: string;
}>();

type AnalysisViewMode = "heatmap" | "bars";

const viewMode = ref<AnalysisViewMode>("heatmap");
const selectedTrackerId = ref(props.trackers[0]?.id ?? "");
const heatmapSelectedDate = ref<string | null>(null);
const barSelectedKey = ref<string | null>(null);
const barGranularity = ref<AnalysisGranularity>("day");
const svgExportError = ref("");

function getToday(): string {
  return getZonedCalendarDate(new Date().toISOString(), props.timezone);
}

function getMonthParts(date: string): { year: number; month: number } {
  return {
    year: Number(date.slice(0, 4)),
    month: Number(date.slice(5, 7)),
  };
}

const today = getToday();
const visibleMonth = ref(getMonthParts(today));
const rangeEndDate = ref(today);
const rangeStartDate = ref(addCalendarDays(today, -29));
const selectedTracker = computed(() =>
  props.trackers.find((tracker) => tracker.id === selectedTrackerId.value),
);
const visibleMonthStart = computed(
  () =>
    `${String(visibleMonth.value.year).padStart(4, "0")}-${String(visibleMonth.value.month).padStart(2, "0")}-01`,
);
const visibleMonthLabel = computed(() =>
  formatCalendarDateLabel(visibleMonthStart.value, {
    month: "long",
    year: "numeric",
  }),
);
const heatmapCells = computed(() => {
  const tracker = selectedTracker.value;
  return tracker
    ? getMonthlyHeatmap(
        tracker,
        props.events,
        props.timezone,
        visibleMonth.value.year,
        visibleMonth.value.month,
      )
    : [];
});
const barResult = computed(() => {
  const tracker = selectedTracker.value;
  if (!tracker) {
    return { buckets: [] as AnalysisBucket[], error: "" };
  }
  try {
    return {
      buckets: aggregateEvents(
        tracker,
        props.events,
        props.timezone,
        rangeStartDate.value,
        rangeEndDate.value,
        barGranularity.value,
      ),
      error: "",
    };
  } catch (error) {
    return {
      buckets: [] as AnalysisBucket[],
      error: error instanceof Error ? error.message : String(error),
    };
  }
});
const barPoints = computed(() => {
  const buckets = barResult.value.buckets;
  if (buckets.length === 0) {
    return [];
  }

  const minimum = buckets.reduce(
    (value, bucket) => Math.min(value, bucket.value),
    0,
  );
  const maximum = buckets.reduce(
    (value, bucket) => Math.max(value, bucket.value),
    0,
  );
  const scaleMaximum = maximum === minimum ? maximum + 1 : maximum;
  const yScale = scaleLinear().domain([minimum, scaleMaximum]).range([100, 0]);
  const zeroPosition = yScale(0);

  return buckets.map((bucket) => {
    const valuePosition = yScale(bucket.value);
    return {
      bucket,
      style: {
        "--zero-position": `${zeroPosition}%`,
        "--bar-top": `${Math.min(valuePosition, zeroPosition)}%`,
        "--bar-height": `${Math.abs(valuePosition - zeroPosition)}%`,
      },
    };
  });
});
const selectedHeatmapCell = computed(() => {
  if (!heatmapSelectedDate.value) {
    return null;
  }
  return (
    heatmapCells.value.find(
      (cell) => cell.date === heatmapSelectedDate.value,
    ) ?? null
  );
});
const selectedBarBucket = computed(
  () =>
    barResult.value.buckets.find(
      (bucket) => bucket.key === barSelectedKey.value,
    ) ?? null,
);
const selectedBucket = computed(() =>
  viewMode.value === "heatmap"
    ? selectedHeatmapCell.value
    : selectedBarBucket.value,
);

watch(
  () => props.trackers.map((tracker) => tracker.id),
  (trackerIds) => {
    if (!trackerIds.includes(selectedTrackerId.value)) {
      selectedTrackerId.value = trackerIds[0] ?? "";
      heatmapSelectedDate.value = null;
      barSelectedKey.value = null;
    }
  },
);

watch(
  () => props.timezone,
  () => {
    const localToday = getToday();
    visibleMonth.value = getMonthParts(localToday);
    rangeEndDate.value = localToday;
    rangeStartDate.value = addCalendarDays(localToday, -29);
    heatmapSelectedDate.value = null;
    barSelectedKey.value = null;
  },
);

watch(selectedTrackerId, () => {
  heatmapSelectedDate.value = null;
  barSelectedKey.value = null;
});

function changeMonth(offset: number): void {
  const date = new Date(
    Date.UTC(visibleMonth.value.year, visibleMonth.value.month - 1 + offset, 1),
  );
  visibleMonth.value = {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
  };
  heatmapSelectedDate.value = null;
}

function selectHeatmapCell(cell: HeatmapCell): void {
  if (cell.date) {
    heatmapSelectedDate.value = cell.date;
  }
}

function getHeatmapLabel(cell: HeatmapCell): string {
  if (!cell.date || !selectedTracker.value) {
    return "";
  }
  return `${formatCalendarDateLabel(cell.date, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  })}: ${formatAnalysisValue(selectedTracker.value, cell.value)}`;
}

function getHeatmapIntensityClass(cell: HeatmapCell): string {
  return `heatmap-${cell.polarity}-${cell.intensity}`;
}

function getBucketLabel(bucket: AnalysisBucket): string {
  if (barGranularity.value === "month") {
    return formatCalendarDateLabel(bucket.startDate, {
      month: "short",
      year: "2-digit",
    });
  }
  if (barGranularity.value === "week") {
    return `${formatCalendarDateLabel(bucket.startDate, {
      month: "short",
      day: "numeric",
    })}–${formatCalendarDateLabel(bucket.endDate, {
      month: "short",
      day: "numeric",
    })}`;
  }
  return formatCalendarDateLabel(bucket.startDate, {
    month: "short",
    day: "numeric",
  });
}

function getBucketAccessibleLabel(bucket: AnalysisBucket): string {
  const tracker = selectedTracker.value;
  if (!tracker) {
    return "";
  }
  const dateRange =
    bucket.startDate === bucket.endDate
      ? formatCalendarDateLabel(bucket.startDate, {
          month: "long",
          day: "numeric",
          year: "numeric",
        })
      : `${formatCalendarDateLabel(bucket.startDate, {
          month: "long",
          day: "numeric",
          year: "numeric",
        })} to ${formatCalendarDateLabel(bucket.endDate, {
          month: "long",
          day: "numeric",
          year: "numeric",
        })}`;
  return `${dateRange}: ${formatAnalysisValue(tracker, bucket.value)}`;
}

function getEventDescription(event: Event): string {
  if (!selectedTracker.value) {
    return "";
  }
  if (event.type === "timestamp") {
    return `Recorded ${formatInTimeZone(event.timestamp, props.timezone)}`;
  }
  if (event.type === "numeric") {
    return `${formatAnalysisValue(selectedTracker.value, event.value)} · ${formatInTimeZone(event.timestamp, props.timezone)}`;
  }

  const segments = event.segments.map(
    (segment) =>
      `${formatInTimeZone(segment.start, props.timezone)} – ${formatInTimeZone(segment.end, props.timezone)}`,
  );
  return segments.join(" · ");
}

function getEventSortTimestamp(event: Event): number {
  return getEventTimestamp(event);
}

function getSelectedSummary(bucket: AnalysisBucket): string {
  const tracker = selectedTracker.value;
  if (!tracker) {
    return "";
  }
  if (tracker.type === "timestamp") {
    return formatAnalysisValue(tracker, bucket.eventCount);
  }
  if (tracker.type === "timerange") {
    return `Total active duration: ${formatDuration(bucket.value)}`;
  }
  return `Aggregated value: ${formatAnalysisValue(tracker, bucket.value)}`;
}

function getEventCountLabel(count: number): string {
  return `${count} ${count === 1 ? "event" : "events"}`;
}

function downloadSvg(): void {
  svgExportError.value = "";
  const tracker = selectedTracker.value;
  if (!tracker) {
    return;
  }
  try {
    const svg =
      viewMode.value === "heatmap"
        ? createHeatmapSvg(tracker, visibleMonthLabel.value, heatmapCells.value)
        : createBarChartSvg(
            tracker,
            barResult.value.buckets,
            barGranularity.value,
          );
    if (viewMode.value === "bars" && barResult.value.error) {
      throw new Error(barResult.value.error);
    }

    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const trackerName =
      tracker.label
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-|-$/g, "") || "tracker";
    anchor.href = url;
    anchor.download = `daymark-${trackerName}-${viewMode.value}.svg`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (error) {
    svgExportError.value =
      error instanceof Error
        ? error.message
        : "Could not export the analysis graphic.";
  }
}
</script>

<template>
  <section class="analysis-view">
    <header v-if="trackers.length > 0" class="analysis-toolbar">
      <label class="analysis-control">
        <span>Tracker</span>
        <select
          v-model="selectedTrackerId"
          aria-label="Select tracker for analysis"
        >
          <option
            v-for="tracker in trackers"
            :key="tracker.id"
            :value="tracker.id"
          >
            {{ tracker.label }} · {{ tracker.type }}
          </option>
        </select>
      </label>

      <div
        class="analysis-view-switch"
        role="group"
        aria-label="Analysis visualization"
      >
        <button
          type="button"
          :aria-pressed="viewMode === 'heatmap'"
          @click="viewMode = 'heatmap'"
        >
          Heatmap
        </button>
        <button
          type="button"
          :aria-pressed="viewMode === 'bars'"
          @click="viewMode = 'bars'"
        >
          Bar chart
        </button>
      </div>
      <button class="button button-quiet" type="button" @click="downloadSvg">
        Export SVG
      </button>
    </header>

    <p v-if="svgExportError" class="analysis-range-error" role="alert">
      {{ svgExportError }}
    </p>

    <div v-if="trackers.length === 0" class="empty-card analysis-empty">
      <span class="empty-icon">◌</span>
      <h2>No trackers to analyze</h2>
      <p class="muted">
        Create a tracker and record data to see local analysis.
      </p>
    </div>

    <template v-else-if="selectedTracker">
      <section
        v-if="viewMode === 'heatmap'"
        class="analysis-panel"
        aria-label="Monthly heatmap"
      >
        <header class="analysis-panel-heading">
          <div>
            <h2>{{ selectedTracker.label }}</h2>
            <p class="muted">Each day is shown in {{ timezone }} time.</p>
          </div>
          <div class="month-navigation" aria-label="Heatmap month navigation">
            <button
              type="button"
              aria-label="Previous month"
              @click="changeMonth(-1)"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                <path d="m14 6-6 6 6 6" />
              </svg>
            </button>
            <h3 aria-live="polite">{{ visibleMonthLabel }}</h3>
            <button
              type="button"
              aria-label="Next month"
              @click="changeMonth(1)"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
                <path d="m10 6 6 6-6 6" />
              </svg>
            </button>
          </div>
        </header>

        <div class="heatmap-weekdays" aria-hidden="true">
          <span
            v-for="weekday in ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']"
            :key="weekday"
          >
            {{ weekday }}
          </span>
        </div>
        <div
          class="analysis-heatmap"
          role="group"
          :aria-label="`${visibleMonthLabel} daily values`"
        >
          <template v-for="cell in heatmapCells" :key="cell.key">
            <span
              v-if="!cell.date"
              class="heatmap-empty-cell"
              aria-hidden="true"
            ></span>
            <button
              v-else
              class="heatmap-day"
              :class="[
                getHeatmapIntensityClass(cell),
                { 'heatmap-day-selected': heatmapSelectedDate === cell.date },
              ]"
              type="button"
              :title="getHeatmapLabel(cell)"
              :aria-label="getHeatmapLabel(cell)"
              :aria-pressed="heatmapSelectedDate === cell.date"
              @click="selectHeatmapCell(cell)"
            >
              {{ Number(cell.date.slice(-2)) }}
            </button>
          </template>
        </div>
        <div class="heatmap-legend" aria-label="Heatmap color scale">
          <span>Less</span>
          <span class="heatmap-legend-cell heatmap-positive-1"></span>
          <span class="heatmap-legend-cell heatmap-positive-2"></span>
          <span class="heatmap-legend-cell heatmap-positive-3"></span>
          <span class="heatmap-legend-cell heatmap-positive-4"></span>
          <span>More</span>
          <span class="heatmap-legend-negative">Negative values use red.</span>
        </div>

        <section
          v-if="selectedHeatmapCell"
          class="analysis-details"
          aria-live="polite"
        >
          <header class="analysis-details-heading">
            <div>
              <h3>
                {{
                  formatCalendarDateLabel(selectedHeatmapCell.startDate, {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  })
                }}
              </h3>
              <p class="muted">{{ getSelectedSummary(selectedHeatmapCell) }}</p>
            </div>
            <span class="count-pill">{{
              getEventCountLabel(selectedHeatmapCell.eventCount)
            }}</span>
          </header>
          <p
            v-if="selectedHeatmapCell.events.length === 0"
            class="muted analysis-no-events"
          >
            No events recorded on this day.
          </p>
          <ul v-else class="analysis-event-list">
            <li
              v-for="event in [...selectedHeatmapCell.events].sort(
                (a, b) => getEventSortTimestamp(a) - getEventSortTimestamp(b),
              )"
              :key="event.id"
            >
              <span
                class="analysis-event-marker"
                :class="`analysis-marker-${event.type}`"
              ></span>
              <span>{{ getEventDescription(event) }}</span>
            </li>
          </ul>
        </section>
      </section>

      <section v-else class="analysis-panel" aria-label="Bar chart">
        <header class="analysis-panel-heading">
          <div>
            <h2>{{ selectedTracker.label }}</h2>
            <p class="muted">Values use the same aggregation as the heatmap.</p>
          </div>
        </header>

        <div class="bar-chart-controls">
          <label class="analysis-control">
            <span>Group by</span>
            <select v-model="barGranularity" aria-label="Group chart by">
              <option value="day">Day</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
            </select>
          </label>
          <label class="analysis-control">
            <span>From</span>
            <input
              v-model="rangeStartDate"
              type="date"
              aria-label="Chart start date"
            />
          </label>
          <label class="analysis-control">
            <span>To</span>
            <input
              v-model="rangeEndDate"
              type="date"
              aria-label="Chart end date"
            />
          </label>
        </div>

        <p v-if="barResult.error" class="analysis-range-error" role="alert">
          {{ barResult.error }}
        </p>
        <div v-else-if="barPoints.length === 0" class="analysis-empty-chart">
          No values in this date range.
        </div>
        <div v-else class="analysis-chart-scroll">
          <div
            class="analysis-bar-grid"
            role="list"
            aria-label="Aggregated values"
          >
            <article
              v-for="point in barPoints"
              :key="point.bucket.key"
              class="analysis-bar-column"
              role="listitem"
            >
              <button
                type="button"
                class="analysis-bar-button"
                :class="{
                  'analysis-bar-negative': point.bucket.value < 0,
                  'analysis-bar-selected': barSelectedKey === point.bucket.key,
                }"
                :title="getBucketAccessibleLabel(point.bucket)"
                :aria-label="getBucketAccessibleLabel(point.bucket)"
                :aria-pressed="barSelectedKey === point.bucket.key"
                @click="barSelectedKey = point.bucket.key"
              >
                <span class="analysis-bar-value">
                  {{ formatAnalysisValue(selectedTracker, point.bucket.value) }}
                </span>
                <span class="analysis-bar-track" :style="point.style">
                  <span class="analysis-bar-fill"></span>
                </span>
                <span class="analysis-bar-label">{{
                  getBucketLabel(point.bucket)
                }}</span>
              </button>
            </article>
          </div>
        </div>

        <section
          v-if="selectedBarBucket"
          class="analysis-details"
          aria-live="polite"
        >
          <header class="analysis-details-heading">
            <div>
              <h3>{{ getBucketAccessibleLabel(selectedBarBucket) }}</h3>
              <p class="muted">{{ getSelectedSummary(selectedBarBucket) }}</p>
            </div>
            <span class="count-pill">{{
              getEventCountLabel(selectedBarBucket.eventCount)
            }}</span>
          </header>
          <p
            v-if="selectedBarBucket.events.length === 0"
            class="muted analysis-no-events"
          >
            No events recorded in this period.
          </p>
          <ul v-else class="analysis-event-list">
            <li
              v-for="event in [...selectedBarBucket.events].sort(
                (a, b) => getEventSortTimestamp(a) - getEventSortTimestamp(b),
              )"
              :key="event.id"
            >
              <span
                class="analysis-event-marker"
                :class="`analysis-marker-${event.type}`"
              ></span>
              <span>{{ getEventDescription(event) }}</span>
            </li>
          </ul>
        </section>
      </section>
    </template>
  </section>
</template>
