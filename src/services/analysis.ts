import type { Event } from "../types/event";
import type { Tracker } from "../types/tracker";
import { getZonedCalendarDate } from "../utils/dates";

export type AnalysisGranularity = "day" | "week" | "month";
export type AnalysisMetric = "count" | "duration" | "average" | "sum" | "daily-average";

export interface AnalysisBucket {
  key: string;
  startDate: string;
  endDate: string;
  value: number;
  eventCount: number;
  events: Event[];
}

export type HeatmapPolarity = "negative" | "neutral" | "positive";

export interface HeatmapCell extends AnalysisBucket {
  date: string | null;
  intensity: number;
  polarity: HeatmapPolarity;
}

interface MutableBucket {
  startDate: string;
  events: Map<string, Event>;
  timestampCount: number;
  numericEvents: Extract<Event, { type: "numeric" }>[];
  durationMs: number;
}

export function aggregateEvents(
  tracker: Tracker,
  events: readonly Event[],
  timeZone: string,
  startDate: string,
  endDate: string,
  granularity: AnalysisGranularity,
  metric?: AnalysisMetric,
): AnalysisBucket[] {
  assertDateRange(startDate, endDate);

  const grouped = new Map<string, MutableBucket>();
  for (const date of iterateCalendarDates(startDate, endDate)) {
    const key = getBucketStartDate(date, granularity);
    if (!grouped.has(key)) {
      grouped.set(key, createMutableBucket(key));
    }
  }

  const matchingEvents = events.filter((event) => event.trackerId === tracker.id);
  if (tracker.type === "timerange") {
    aggregateTimeranges(matchingEvents, grouped, timeZone, startDate, endDate, granularity);
  } else {
    for (const event of matchingEvents) {
      if (event.type !== tracker.type) {
        continue;
      }

      const eventDate = getZonedCalendarDate(event.timestamp, timeZone);
      if (eventDate < startDate || eventDate > endDate) {
        continue;
      }

      const key = getBucketStartDate(eventDate, granularity);
      const bucket = grouped.get(key);
      if (!bucket) {
        continue;
      }

      bucket.events.set(event.id, event);
      if (event.type === "timestamp") {
        bucket.timestampCount += 1;
      } else {
        bucket.numericEvents.push(event);
      }
    }
  }

  return Array.from(grouped.entries(), ([key, bucket]) => {
    const bucketEvents = Array.from(bucket.events.values()).sort(
      (left, right) => getEventTimestamp(left) - getEventTimestamp(right),
    );
    return {
      key,
      startDate: bucket.startDate,
      endDate: getBucketEndDate(bucket.startDate, granularity),
      value: getAggregatedValue(tracker, bucket, metric, countDaysInRange(
        bucket.startDate, getBucketEndDate(bucket.startDate, granularity), startDate, endDate,
      )),
      eventCount: bucketEvents.length,
      events: bucketEvents,
    };
  });
}

export function getMonthlyHeatmap(
  tracker: Tracker,
  events: readonly Event[],
  timeZone: string,
  year: number,
  month: number,
  metric?: AnalysisMetric,
  scaleMaximum?: number,
): HeatmapCell[] {
  assertMonth(year, month);
  const firstDate = formatCalendarDate(year, month, 1);
  const nextMonth = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  const lastDate = addCalendarDays(
    formatCalendarDate(nextMonth.year, nextMonth.month, 1),
    -1,
  );
  const buckets = aggregateEvents(
    tracker,
    events,
    timeZone,
    firstDate,
    lastDate,
    "day",
    metric,
  );
  const bucketByDate = new Map(buckets.map((bucket) => [bucket.startDate, bucket]));
  const values = buckets.map((bucket) => bucket.value);
  const maxMagnitude = scaleMaximum ?? Math.max(0, ...values.map((value) => Math.abs(value)));
  const leadingCells = (getUtcDate(firstDate).getUTCDay() + 6) % 7;
  const numberOfDays = getUtcDate(lastDate).getUTCDate();
  const totalCells = Math.ceil((leadingCells + numberOfDays) / 7) * 7;
  const cells: HeatmapCell[] = [];

  for (let index = 0; index < totalCells; index += 1) {
    const dayOfMonth = index - leadingCells + 1;
    if (dayOfMonth < 1 || dayOfMonth > numberOfDays) {
      cells.push({
        date: null,
        key: `blank-${index}`,
        startDate: "",
        endDate: "",
        value: 0,
        eventCount: 0,
        events: [],
        intensity: 0,
        polarity: "neutral",
      });
      continue;
    }

    const date = formatCalendarDate(year, month, dayOfMonth);
    const bucket = bucketByDate.get(date);
    const value = bucket?.value ?? 0;
    cells.push({
      date,
      key: date,
      startDate: date,
      endDate: date,
      value,
      eventCount: bucket?.eventCount ?? 0,
      events: bucket?.events ?? [],
      intensity: value === 0 || maxMagnitude === 0
        ? 0
        : Math.min(4, Math.max(1, Math.ceil((Math.abs(value) / maxMagnitude) * 4))),
      polarity: value < 0 ? "negative" : value > 0 ? "positive" : "neutral",
    });
  }

  return cells;
}

export function getRecordedDailyValues(
  tracker: Tracker,
  events: readonly Event[],
  timeZone: string,
  metric?: AnalysisMetric,
): AnalysisBucket[] {
  const grouped = new Map<string, MutableBucket>();
  const bucketFor = (date: string) => {
    let bucket = grouped.get(date);
    if (!bucket) {
      bucket = createMutableBucket(date);
      grouped.set(date, bucket);
    }
    return bucket;
  };
  for (const event of events) {
    if (event.trackerId !== tracker.id || event.type !== tracker.type) continue;
    if (event.type === "timerange") {
      for (const segment of event.segments) {
        forEachTimerangeDay(event.id, Date.parse(segment.start), Date.parse(segment.end), timeZone, (date, duration) => {
          const bucket = bucketFor(date);
          bucket.durationMs += duration;
          bucket.events.set(event.id, event);
        });
      }
    } else {
      const bucket = bucketFor(getZonedCalendarDate(event.timestamp, timeZone));
      bucket.events.set(event.id, event);
      if (event.type === "timestamp") bucket.timestampCount += 1;
      else bucket.numericEvents.push(event);
    }
  }
  return Array.from(grouped.values(), (bucket) => ({
    key: bucket.startDate,
    startDate: bucket.startDate,
    endDate: bucket.startDate,
    value: getAggregatedValue(tracker, bucket, metric, 1),
    eventCount: bucket.events.size,
    events: Array.from(bucket.events.values()).sort((a, b) => getEventTimestamp(a) - getEventTimestamp(b)),
  })).sort((a, b) => a.startDate.localeCompare(b.startDate));
}

export function getEventTimestamp(event: Event): number {
  if (event.type !== "timerange") {
    return Date.parse(event.timestamp);
  }
  return event.segments.reduce(
    (earliest, segment) => Math.min(earliest, Date.parse(segment.start)),
    Number.POSITIVE_INFINITY,
  );
}

export function formatAnalysisValue(tracker: Tracker, value: number): string {
  if (tracker.type === "timestamp") {
    return `${value} ${value === 1 ? "event" : "events"}`;
  }
  if (tracker.type === "timerange") {
    return formatDuration(value);
  }

  const formatted = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
  }).format(value);
  return tracker.unit ? `${formatted} ${tracker.unit}` : formatted;
}

export function formatDuration(durationMs: number): string {
  let totalSeconds = Math.floor(Math.max(0, durationMs) / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  totalSeconds %= 86_400;
  const hours = Math.floor(totalSeconds / 3_600);
  totalSeconds %= 3_600;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];

  if (days > 0) {
    parts.push(`${days}d`);
  }
  if (hours > 0) {
    parts.push(`${hours}h`);
  }
  if (minutes > 0) {
    parts.push(`${minutes}m`);
  }
  if (seconds > 0 || parts.length === 0) {
    parts.push(`${seconds}s`);
  }
  return parts.join(" ");
}

export function formatCalendarDateLabel(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, {
    ...options,
    timeZone: "UTC",
  }).format(new Date(`${date}T12:00:00.000Z`));
}

export function addCalendarDays(date: string, days: number): string {
  const utcDate = getUtcDate(date);
  utcDate.setUTCDate(utcDate.getUTCDate() + days);
  return formatCalendarDate(
    utcDate.getUTCFullYear(),
    utcDate.getUTCMonth() + 1,
    utcDate.getUTCDate(),
  );
}

function aggregateTimeranges(
  events: readonly Event[],
  grouped: Map<string, MutableBucket>,
  timeZone: string,
  startDate: string,
  endDate: string,
  granularity: AnalysisGranularity,
): void {
  const rangeStart = getStartOfZonedDay(startDate, timeZone);
  const rangeEnd = getStartOfZonedDay(addCalendarDays(endDate, 1), timeZone);

  for (const event of events) {
    if (event.type !== "timerange") {
      continue;
    }

    for (const segment of event.segments) {
      const cursor = Math.max(Date.parse(segment.start), rangeStart);
      const segmentEnd = Math.min(Date.parse(segment.end), rangeEnd);
      forEachTimerangeDay(event.id, cursor, segmentEnd, timeZone, (date, duration) => {
        const key = getBucketStartDate(date, granularity);
        const bucket = grouped.get(key);
        if (bucket) {
          bucket.durationMs += duration;
          bucket.events.set(event.id, event);
        }
      });
    }
  }
}

function forEachTimerangeDay(
  eventId: string,
  start: number,
  end: number,
  timeZone: string,
  visit: (date: string, duration: number) => void,
): void {
  let cursor = start;
  while (cursor < end) {
    const date = getZonedCalendarDate(new Date(cursor).toISOString(), timeZone);
    const nextDay = getStartOfZonedDay(addCalendarDays(date, 1), timeZone);
    const sliceEnd = Math.min(end, nextDay);
    if (sliceEnd <= cursor) {
      throw new RangeError(`Unable to split timerange event ${eventId} at a calendar-day boundary.`);
    }
    visit(date, sliceEnd - cursor);
    cursor = sliceEnd;
  }
}

function getStartOfZonedDay(date: string, timeZone: string): number {
  const approximate = getUtcDate(date).getTime();
  let low = approximate - 36 * 60 * 60 * 1000;
  let high = approximate + 36 * 60 * 60 * 1000;

  if (getZonedCalendarDate(new Date(high).toISOString(), timeZone) < date) {
    throw new RangeError(`Unable to locate the start of ${date} in ${timeZone}.`);
  }

  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const localDate = getZonedCalendarDate(new Date(middle).toISOString(), timeZone);
    if (localDate >= date) {
      high = middle;
    } else {
      low = middle;
    }
  }
  return high;
}

function getAggregatedValue(
  tracker: Tracker,
  bucket: MutableBucket,
  metric?: AnalysisMetric,
  dayCount = 1,
): number {
  if (metric === "count") return bucket.events.size;
  if (tracker.type === "timestamp") {
    return metric === "daily-average" ? bucket.timestampCount / dayCount : bucket.timestampCount;
  }
  if (tracker.type === "timerange") {
    return metric === "daily-average" ? bucket.durationMs / dayCount : bucket.durationMs;
  }

  const values = bucket.numericEvents.map((event) => event.value);
  if (values.length === 0) {
    return 0;
  }

  if (metric === "daily-average") {
    return values.reduce((total, value) => total + value, 0) / dayCount;
  }
  switch (metric === "sum" || metric === "average" ? metric : tracker.aggregation) {
    case "sum":
      return values.reduce((total, value) => total + value, 0);
    case "average":
      return values.reduce((total, value) => total + value, 0) / values.length;
    case "minimum":
      return values.reduce((minimum, value) => Math.min(minimum, value), values[0]);
    case "maximum":
      return values.reduce((maximum, value) => Math.max(maximum, value), values[0]);
    case "count":
      return values.length;
    case "latest":
      return bucket.numericEvents.reduce((latest, event) =>
        getEventTimestamp(event) > getEventTimestamp(latest) ? event : latest,
      ).value;
  }
}

function countDaysInRange(bucketStart: string, bucketEnd: string, rangeStart: string, rangeEnd: string): number {
  const start = bucketStart > rangeStart ? bucketStart : rangeStart;
  const end = bucketEnd < rangeEnd ? bucketEnd : rangeEnd;
  return Math.round((getUtcDate(end).getTime() - getUtcDate(start).getTime()) / 86_400_000) + 1;
}

function createMutableBucket(startDate: string): MutableBucket {
  return {
    startDate,
    events: new Map(),
    timestampCount: 0,
    numericEvents: [],
    durationMs: 0,
  };
}

function getBucketStartDate(date: string, granularity: AnalysisGranularity): string {
  if (granularity === "day") {
    return date;
  }
  if (granularity === "month") {
    return `${date.slice(0, 7)}-01`;
  }

  const dayOfWeek = getUtcDate(date).getUTCDay();
  return addCalendarDays(date, -((dayOfWeek + 6) % 7));
}

function getBucketEndDate(startDate: string, granularity: AnalysisGranularity): string {
  if (granularity === "day") {
    return startDate;
  }
  if (granularity === "week") {
    return addCalendarDays(startDate, 6);
  }

  const year = Number(startDate.slice(0, 4));
  const month = Number(startDate.slice(5, 7));
  const nextMonth = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return addCalendarDays(formatCalendarDate(nextMonth.year, nextMonth.month, 1), -1);
}

function assertDateRange(startDate: string, endDate: string): void {
  assertCalendarDate(startDate);
  assertCalendarDate(endDate);
  if (startDate > endDate) {
    throw new RangeError("The start date must be on or before the end date.");
  }
}

function assertCalendarDate(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError("Calendar dates must use YYYY-MM-DD format.");
  }
  const parsed = getUtcDate(date);
  if (formatCalendarDate(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, parsed.getUTCDate()) !== date) {
    throw new TypeError(`Invalid calendar date: ${date}.`);
  }
}

function assertMonth(year: number, month: number): void {
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    throw new RangeError("Year must be an integer between 1 and 9999.");
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError("Month must be an integer between 1 and 12.");
  }
}

function getUtcDate(date: string): Date {
  assertCalendarDateShape(date);
  const [year, month, day] = date.split("-").map(Number);
  const utcDate = new Date(0);
  utcDate.setUTCFullYear(year, month - 1, day);
  utcDate.setUTCHours(0, 0, 0, 0);
  return utcDate;
}

function assertCalendarDateShape(date: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError("Calendar dates must use YYYY-MM-DD format.");
  }
}

function formatCalendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function* iterateCalendarDates(startDate: string, endDate: string): Iterable<string> {
  for (let date = startDate; date <= endDate; date = addCalendarDays(date, 1)) {
    yield date;
  }
}
