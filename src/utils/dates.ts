import type { HourFormat } from "../types/localDatabase";

export type AmbiguousTimeDisambiguation = "earlier" | "later" | "reject";

export interface LocalDateTimeOptions {
  disambiguation?: AmbiguousTimeDisambiguation;
}

export interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

interface LocalDateTimeParts extends ZonedDateTimeParts {
  millisecond: number;
}

const UTC_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
const ISO_TIMESTAMP_WITH_ZONE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|[+-]\d{2}:\d{2})$/;
const LOCAL_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>();

export function toUtcIsoString(value: Date | string): string {
  if (typeof value === "string") {
    const match = ISO_TIMESTAMP_WITH_ZONE_PATTERN.exec(value);
    if (!match) {
      throw new TypeError("Timestamp strings must include a UTC designator or numeric offset.");
    }
    assertValidDateTime(parseNumericParts(match), "Timestamp");
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError("Timestamp must be a valid date.");
  }
  return date.toISOString();
}

export function assertUtcTimestamp(value: unknown, fieldName = "Timestamp"): asserts value is string {
  if (typeof value !== "string") {
    throw new TypeError(`${fieldName} must be a UTC ISO 8601 string.`);
  }

  const match = UTC_TIMESTAMP_PATTERN.exec(value);
  if (!match) {
    throw new TypeError(`${fieldName} must be a UTC ISO 8601 string ending in Z.`);
  }

  const parts = parseNumericParts(match);
  assertValidDateTime(parts, fieldName);
}

export function getZonedDateTimeParts(
  timestamp: string,
  timeZone: string,
): ZonedDateTimeParts {
  assertUtcTimestamp(timestamp);
  const formatter = createZonedFormatter(timeZone);
  const values = new Map(
    formatter
      .formatToParts(new Date(timestamp))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]),
  );

  return {
    year: requiredPart(values, "year"),
    month: requiredPart(values, "month"),
    day: requiredPart(values, "day"),
    hour: requiredPart(values, "hour"),
    minute: requiredPart(values, "minute"),
    second: requiredPart(values, "second"),
  };
}

export function getZonedCalendarDate(timestamp: string, timeZone: string): string {
  const parts = getZonedDateTimeParts(timestamp, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function localDateTimeToUtc(
  localDateTime: string,
  timeZone: string,
  options: LocalDateTimeOptions = {},
): string {
  const match = LOCAL_DATE_TIME_PATTERN.exec(localDateTime);
  if (!match) {
    throw new TypeError("Local date and time must use YYYY-MM-DDTHH:mm[:ss[.sss]] format.");
  }

  const parts = parseNumericParts(match);
  assertValidDateTime(parts, "Local date and time");
  createZonedFormatter(timeZone);

  const localEpoch = makeUtcEpoch(parts);
  const offsets = new Set<number>();
  const samplingStep = 6 * 60 * 60 * 1000;
  for (let delta = -48 * 60 * 60 * 1000; delta <= 48 * 60 * 60 * 1000; delta += samplingStep) {
    const sample = localEpoch + delta;
    offsets.add(getTimeZoneOffset(sample, timeZone));
  }

  const candidates = Array.from(offsets, (offset) => localEpoch - offset)
    .filter((candidate) => sameLocalTime(candidate, parts, timeZone))
    .sort((left, right) => left - right);

  if (candidates.length === 0) {
    throw new RangeError(
      `The local time ${localDateTime} does not exist in ${timeZone} because of a timezone transition.`,
    );
  }

  if (candidates.length > 1) {
    const disambiguation = options.disambiguation ?? "reject";
    if (disambiguation === "reject") {
      throw new RangeError(
        `The local time ${localDateTime} occurs more than once in ${timeZone}; choose earlier or later.`,
      );
    }
    return new Date(
      disambiguation === "earlier" ? candidates[0] : candidates[candidates.length - 1],
    ).toISOString();
  }

  return new Date(candidates[0]).toISOString();
}

export function formatInTimeZone(
  timestamp: string,
  timeZone: string,
  timeStyle: "short" | "medium" = "short",
  hourFormat: HourFormat = "system",
): string {
  assertUtcTimestamp(timestamp);
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle,
    timeZone,
    ...(hourFormat === "system" ? {} : { hourCycle: hourFormat === "12" ? "h12" : "h23" }),
  }).format(new Date(timestamp));
}

function parseNumericParts(match: RegExpExecArray): LocalDateTimeParts {
  const millisecondText = match[7] ?? "";
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6] ?? 0),
    millisecond: Number(millisecondText.padEnd(3, "0") || 0),
  };
}

function assertValidDateTime(parts: LocalDateTimeParts, fieldName: string): void {
  const date = new Date(makeUtcEpoch(parts));
  if (
    date.getUTCFullYear() !== parts.year ||
    date.getUTCMonth() + 1 !== parts.month ||
    date.getUTCDate() !== parts.day ||
    parts.hour > 23 ||
    parts.minute > 59 ||
    parts.second > 59
  ) {
    throw new TypeError(`${fieldName} contains an invalid date or time.`);
  }
}

function makeUtcEpoch(parts: LocalDateTimeParts): number {
  const date = new Date(0);
  date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  date.setUTCHours(parts.hour, parts.minute, parts.second, parts.millisecond);
  return date.getTime();
}

function createZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = zonedFormatterCache.get(timeZone);
  if (cached) {
    return cached;
  }

  try {
    const formatter = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    zonedFormatterCache.set(timeZone, formatter);
    return formatter;
  } catch (error) {
    if (error instanceof RangeError) {
      throw new RangeError(`Unknown IANA timezone: ${timeZone}`);
    }
    throw error;
  }
}

function getTimeZoneOffset(timestamp: number, timeZone: string): number {
  const instant = Math.floor(timestamp / 1000) * 1000;
  const parts = getZonedDateTimeParts(new Date(instant).toISOString(), timeZone);
  const localAsUtc = makeUtcEpoch({ ...parts, millisecond: 0 });
  return localAsUtc - instant;
}

function sameLocalTime(
  timestamp: number,
  expected: LocalDateTimeParts,
  timeZone: string,
): boolean {
  const actual = getZonedDateTimeParts(new Date(timestamp).toISOString(), timeZone);
  return (
    actual.year === expected.year &&
    actual.month === expected.month &&
    actual.day === expected.day &&
    actual.hour === expected.hour &&
    actual.minute === expected.minute &&
    actual.second === expected.second &&
    new Date(timestamp).getUTCMilliseconds() === expected.millisecond
  );
}

function requiredPart(values: Map<string, number>, name: string): number {
  const value = values.get(name);
  if (value === undefined) {
    throw new Error(`Timezone formatter did not return ${name}.`);
  }
  return value;
}
