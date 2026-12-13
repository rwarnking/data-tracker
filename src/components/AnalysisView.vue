<script setup lang="ts">
import { scaleLinear } from "d3-scale";
import { computed, ref, watch } from "vue";
import EventHistory from "./EventHistory.vue";
import {
  addCalendarDays,
  aggregateEvents,
  formatAnalysisValue,
  formatCalendarDateLabel,
  formatDuration,
  getEventTimestamp,
  getMonthlyHeatmap,
  getRecordedDailyValues,
  type AnalysisBucket,
  type AnalysisGranularity,
  type HeatmapCell,
  type AnalysisMetric,
} from "../services/analysis";
import {
  createBarChartSvg,
  createHeatmapSvg,
  createLineChartSvg,
} from "../services/analysisSvg";
import type { Event } from "../types/event";
import type {
  HourFormat,
  LocalActivityEntry,
  LocalEventRecord,
} from "../types/localDatabase";
import type { Tracker, TrackerType } from "../types/tracker";
import { formatInTimeZone, getZonedCalendarDate } from "../utils/dates";

const props = defineProps<{
  trackers: readonly Tracker[];
  records: LocalEventRecord[];
  activity: LocalActivityEntry[];
  timezone: string;
  hourFormat?: HourFormat;
  disabled?: boolean;
}>();

const emit = defineEmits<{ edit: [event: Event]; delete: [eventId: string] }>();
const events = computed(() => props.records.map((record) => record.event));
type AnalysisViewMode = "table" | "heatmap" | "bars" | "lines";

const viewMode = ref<AnalysisViewMode>("table");
const tableTrackerId = ref("");
const selectedTrackerId = ref(props.trackers[0]?.id ?? "");
const lineTrackerType = ref<TrackerType>(
  props.trackers[0]?.type ?? "timestamp",
);
const calendarMetric = ref<AnalysisMetric>("count");
const barAggregation = ref<"sum" | "daily-average">("sum");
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
const recordedDays = computed(() =>
  selectedTracker.value
    ? getRecordedDailyValues(
        selectedTracker.value,
        events.value,
        props.timezone,
        calendarMetric.value,
      )
    : [],
);
const allTimeMaximum = computed(() =>
  recordedDays.value.length
    ? recordedDays.value.reduce(
        (maximum, bucket) => Math.max(maximum, bucket.value),
        -Infinity,
      )
    : 0,
);
const allTimeMagnitude = computed(() =>
  recordedDays.value.reduce(
    (maximum, bucket) => Math.max(maximum, Math.abs(bucket.value)),
    0,
  ),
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
        events.value,
        props.timezone,
        visibleMonth.value.year,
        visibleMonth.value.month,
        calendarMetric.value,
        allTimeMagnitude.value,
      )
    : [];
});
const monthMaximum = computed(() => {
  const recorded = heatmapCells.value.filter(
    (cell) => cell.date && cell.eventCount > 0,
  );
  return recorded.length ? Math.max(...recorded.map((cell) => cell.value)) : 0;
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
        events.value,
        props.timezone,
        rangeStartDate.value,
        rangeEndDate.value,
        barGranularity.value,
        barAggregation.value,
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
const lineTrackers = computed(() =>
  props.trackers.filter((tracker) => tracker.type === lineTrackerType.value),
);
const lineResult = computed(() => {
  try {
    const series = lineTrackers.value.map((tracker) => ({
      tracker,
      buckets: aggregateEvents(
        tracker,
        events.value,
        props.timezone,
        rangeStartDate.value,
        rangeEndDate.value,
        "day",
        tracker.type === "numeric"
          ? "average"
          : tracker.type === "timerange"
            ? "duration"
            : "count",
      ),
    }));
    return { series, error: "" };
  } catch (error) {
    return {
      series: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
});
const lineGeometry = computed(() => {
  const series = lineResult.value.series;
  const values = series.flatMap(({ tracker, buckets }) =>
    buckets
      .filter((bucket) => tracker.type !== "numeric" || bucket.eventCount > 0)
      .map((bucket) => bucket.value),
  );
  const minimum = values.reduce((value, item) => Math.min(value, item), 0);
  const maximum = values.reduce((value, item) => Math.max(value, item), 0);
  const y = scaleLinear()
    .domain([minimum, maximum === minimum ? maximum + 1 : maximum])
    .range([220, 20]);
  const count = series[0]?.buckets.length ?? 0;
  return {
    minimum,
    maximum,
    zero: y(0),
    series: series.map(({ tracker, buckets }, seriesIndex) => {
      const segments: {
        x: number;
        y: number;
        date: string;
        value: number;
      }[][] = [[]];
      buckets.forEach((bucket, index) => {
        if (tracker.type === "numeric" && !bucket.eventCount) {
          return;
        } else {
          const x = count <= 1 ? 360 : 55 + (index * 630) / (count - 1);
          segments[segments.length - 1].push({
            x,
            y: y(bucket.value),
            date: bucket.startDate,
            value: bucket.value,
          });
        }
      });
      return {
        tracker,
        color: LINE_COLORS[seriesIndex % LINE_COLORS.length],
        segments: segments.filter((segment) => segment.length),
      };
    }),
  };
});
const LINE_COLORS = [
  "#61ddc3",
  "#f6b85d",
  "#8ea9ff",
  "#ff8585",
  "#d0a0ff",
  "#86d477",
];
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
        "--horizontal-zero": `${100 - zeroPosition}%`,
        "--bar-left": `${100 - Math.max(valuePosition, zeroPosition)}%`,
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

watch(
  selectedTrackerId,
  () => {
    heatmapSelectedDate.value = null;
    barSelectedKey.value = null;
    calendarMetric.value =
      selectedTracker.value?.type === "timerange"
        ? "duration"
        : selectedTracker.value?.type === "numeric"
          ? "average"
          : "count";
  },
  { immediate: true },
);
watch(viewMode, () => {
  svgExportError.value = "";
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
  })}: ${formatMetricValue(selectedTracker.value, cell.value, calendarMetric.value)}`;
}

function formatMetricValue(
  tracker: Tracker,
  value: number,
  metric: AnalysisMetric,
): string {
  if (metric === "count") {
    const formatted = new Intl.NumberFormat(undefined, {
      maximumFractionDigits: 2,
    }).format(value);
    return `${formatted} ${value === 1 ? "event" : "events"}`;
  }
  if (tracker.type === "timestamp") {
    const formatted = new Intl.NumberFormat(undefined, {
      maximumFractionDigits: 2,
    }).format(value);
    return `${formatted} ${value === 1 ? "event" : "events"}`;
  }
  return formatAnalysisValue(tracker, value);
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
  return `${dateRange}: ${formatMetricValue(tracker, bucket.value, barAggregation.value)}`;
}

function getEventDescription(event: Event): string {
  if (!selectedTracker.value) {
    return "";
  }
  if (event.type === "timestamp") {
    return `Recorded ${formatInTimeZone(event.timestamp, props.timezone, "short", props.hourFormat)}`;
  }
  if (event.type === "numeric") {
    return `${formatAnalysisValue(selectedTracker.value, event.value)} · ${formatInTimeZone(event.timestamp, props.timezone, "short", props.hourFormat)}`;
  }

  const segments = event.segments.map(
    (segment) =>
      `${formatInTimeZone(segment.start, props.timezone, "short", props.hourFormat)} – ${formatInTimeZone(segment.end, props.timezone, "short", props.hourFormat)}`,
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
    return formatMetricValue(
      tracker,
      bucket.value,
      viewMode.value === "heatmap"
        ? calendarMetric.value
        : barAggregation.value,
    );
  }
  if (viewMode.value === "heatmap" && calendarMetric.value === "count") {
    return formatMetricValue(tracker, bucket.value, "count");
  }
  if (tracker.type === "timerange") {
    return `${viewMode.value === "bars" && barAggregation.value === "daily-average" ? "Average daily duration" : "Total active duration"}: ${formatDuration(bucket.value)}`;
  }
  return `Aggregated value: ${formatAnalysisValue(tracker, bucket.value)}`;
}

function getEventCountLabel(count: number): string {
  return `${count} ${count === 1 ? "event" : "events"}`;
}

function formatLineValue(value: number): string {
  return lineTrackerType.value === "timerange"
    ? formatDuration(value)
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
        value,
      );
}

function downloadSvg(): void {
  svgExportError.value = "";
  const tracker = selectedTracker.value;
  if (!tracker && viewMode.value !== "lines") {
    return;
  }
  try {
    const svg =
      viewMode.value === "lines"
        ? createLineChartSvg(
            lineGeometry.value,
            rangeStartDate.value,
            rangeEndDate.value,
            lineTrackerType.value,
          )
        : viewMode.value === "heatmap" && tracker
          ? createHeatmapSvg(
              tracker,
              visibleMonthLabel.value,
              heatmapCells.value,
              calendarMetric.value,
            )
          : tracker
            ? createBarChartSvg(
                tracker,
                barResult.value.buckets,
                barGranularity.value,
                barAggregation.value,
              )
            : "";
    if (viewMode.value === "bars" && barResult.value.error) {
      throw new Error(barResult.value.error);
    }
    if (viewMode.value === "lines" && lineResult.value.error)
      throw new Error(lineResult.value.error);

    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const trackerName =
      (viewMode.value === "lines"
        ? lineTrackerType.value
        : (tracker?.label ?? "tracker")
      )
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
    <header class="analysis-toolbar">
      <div
        class="analysis-view-switch"
        role="group"
        aria-label="History visualization"
      >
        <button
          type="button"
          :aria-pressed="viewMode === 'table'"
          @click="viewMode = 'table'"
        >
          Table
        </button>
        <button
          type="button"
          :aria-pressed="viewMode === 'heatmap'"
          @click="viewMode = 'heatmap'"
        >
          Calendar
        </button>
        <button
          type="button"
          :aria-pressed="viewMode === 'bars'"
          @click="viewMode = 'bars'"
        >
          Bar chart
        </button>
        <button
          type="button"
          :aria-pressed="viewMode === 'lines'"
          @click="viewMode = 'lines'"
        >
          Line chart
        </button>
      </div>
      <label v-if="viewMode === 'table'" class="analysis-control">
        <span>Filter by tracker</span>
        <select v-model="tableTrackerId" aria-label="Filter by tracker">
          <option value="">All trackers</option>
          <option
            v-for="tracker in trackers"
            :key="tracker.id"
            :value="tracker.id"
          >
            {{ tracker.label }}
          </option>
        </select>
      </label>
      <label v-else-if="viewMode === 'lines'" class="analysis-control">
        <span>Tracker type</span>
        <select v-model="lineTrackerType" aria-label="Select tracker type">
          <option value="timestamp">Timestamp</option>
          <option value="timerange">Timerange</option>
          <option value="numeric">Numeric</option>
        </select>
      </label>
      <label v-else class="analysis-control">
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
    </header>

    <EventHistory
      v-if="viewMode === 'table'"
      :events="records"
      :trackers="trackers"
      :activity="activity"
      :timezone="timezone"
      :hour-format="hourFormat"
      :tracker-id="tableTrackerId"
      :disabled="disabled"
      @edit="emit('edit', $event)"
      @delete="emit('delete', $event)"
    />

    <div v-else-if="trackers.length === 0" class="empty-card analysis-empty">
      <span class="empty-icon">◌</span>
      <h2>No trackers to analyze</h2>
      <p class="muted">
        Create a tracker and record data to see local analysis.
      </p>
    </div>

    <template v-else>
      <section
        v-if="viewMode === 'heatmap' && selectedTracker"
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

        <label
          v-if="selectedTracker.type !== 'timestamp'"
          class="analysis-control metric-control"
        >
          <span>Show</span>
          <select v-model="calendarMetric" aria-label="Calendar metric">
            <option value="count">Occurrence count</option>
            <option
              v-if="selectedTracker.type === 'timerange'"
              value="duration"
            >
              Duration
            </option>
            <option v-if="selectedTracker.type === 'numeric'" value="average">
              Daily average
            </option>
          </select>
        </label>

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
        <p class="heatmap-maxima">
          Month maximum:
          {{ formatMetricValue(selectedTracker, monthMaximum, calendarMetric) }}
          · All-time maximum:
          {{
            formatMetricValue(selectedTracker, allTimeMaximum, calendarMetric)
          }}
        </p>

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

      <section
        v-else-if="viewMode === 'bars' && selectedTracker"
        class="analysis-panel"
        aria-label="Bar chart"
      >
        <header class="analysis-panel-heading">
          <div>
            <h2>{{ selectedTracker.label }}</h2>
            <p class="muted">
              Average is the daily total averaged over the selected days,
              including days without events.
            </p>
          </div>
        </header>

        <div class="bar-chart-controls">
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
          <label class="analysis-control chart-grouping">
            <span>Group by</span>
            <select v-model="barGranularity" aria-label="Group chart by">
              <option value="day">Day</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
            </select>
          </label>
          <label class="analysis-control">
            <span>Aggregation</span>
            <select v-model="barAggregation" aria-label="Bar aggregation">
              <option value="sum">Sum</option>
              <option value="daily-average">Average per day</option>
            </select>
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
                  {{
                    formatMetricValue(
                      selectedTracker,
                      point.bucket.value,
                      barAggregation,
                    )
                  }}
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

      <section
        v-else-if="viewMode === 'lines'"
        class="analysis-panel"
        aria-label="Line chart"
      >
        <header class="analysis-panel-heading">
          <div>
            <h2>Tracker trends</h2>
            <p class="muted">
              Daily counts, total duration, or numeric averages. Numeric
              trackers share one axis even when their units differ.
            </p>
          </div>
        </header>
        <div class="bar-chart-controls">
          <label class="analysis-control"
            ><span>From</span
            ><input
              v-model="rangeStartDate"
              type="date"
              aria-label="Chart start date"
          /></label>
          <label class="analysis-control"
            ><span>To</span
            ><input
              v-model="rangeEndDate"
              type="date"
              aria-label="Chart end date"
          /></label>
        </div>
        <p v-if="lineResult.error" class="analysis-range-error" role="alert">
          {{ lineResult.error }}
        </p>
        <p v-else-if="!lineTrackers.length" class="analysis-empty-chart">
          No trackers of this type.
        </p>
        <template v-else>
          <svg
            class="line-chart"
            viewBox="0 0 720 250"
            role="img"
            :aria-label="`Daily ${lineTrackerType} tracker values from ${rangeStartDate} to ${rangeEndDate}`"
          >
            <line
              x1="55"
              :y1="lineGeometry.zero"
              x2="685"
              :y2="lineGeometry.zero"
              stroke="#778596"
            />
            <text x="2" y="24">
              {{ formatLineValue(lineGeometry.maximum) }}
            </text>
            <text x="2" y="220">
              {{ formatLineValue(lineGeometry.minimum) }}
            </text>
            <g v-for="series in lineGeometry.series" :key="series.tracker.id">
              <g v-for="(segment, index) in series.segments" :key="index">
                <polyline
                  :points="
                    segment.map((point) => `${point.x},${point.y}`).join(' ')
                  "
                  fill="none"
                  :stroke="series.color"
                  stroke-width="2"
                />
                <circle
                  v-for="point in segment"
                  :key="point.date"
                  :cx="point.x"
                  :cy="point.y"
                  r="2.5"
                  :fill="series.color"
                >
                  <title>
                    {{ series.tracker.label }} · {{ point.date }}:
                    {{
                      formatMetricValue(
                        series.tracker,
                        point.value,
                        series.tracker.type === "numeric"
                          ? "average"
                          : series.tracker.type === "timerange"
                            ? "duration"
                            : "count",
                      )
                    }}
                  </title>
                </circle>
              </g>
            </g>
            <text x="55" y="245">{{ rangeStartDate }}</text>
            <text x="685" y="245" text-anchor="end">{{ rangeEndDate }}</text>
          </svg>
          <ul class="line-legend">
            <li v-for="series in lineGeometry.series" :key="series.tracker.id">
              <span :style="{ backgroundColor: series.color }"></span
              >{{ series.tracker.label
              }}<template
                v-if="series.tracker.type === 'numeric' && series.tracker.unit"
              >
                ({{ series.tracker.unit }})</template
              >
            </li>
          </ul>
        </template>
      </section>
    </template>
    <button
      v-if="
        viewMode !== 'table' &&
        trackers.length &&
        (viewMode !== 'lines' || lineTrackers.length)
      "
      class="button button-quiet analysis-export"
      type="button"
      @click="downloadSvg"
    >
      Export SVG
    </button>
    <p v-if="svgExportError" class="analysis-range-error" role="alert">
      {{ svgExportError }}
    </p>
  </section>
</template>
