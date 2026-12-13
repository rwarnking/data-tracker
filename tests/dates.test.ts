import { describe, expect, it } from "vitest";
import {
  assertUtcTimestamp,
  formatInTimeZone,
  getZonedCalendarDate,
  localDateTimeToUtc,
  toUtcIsoString,
} from "../src/utils/dates";

describe("date and time handling", () => {
  it("formats midnight and afternoon using the selected clock", () => {
    const midnight = "2026-03-01T00:15:00.000Z";
    const afternoon = "2026-03-01T13:15:00.000Z";
    for (const [timestamp, cycle] of [[midnight, "h23"], [afternoon, "h12"]] as const) {
      expect(formatInTimeZone(timestamp, "UTC", "short", cycle === "h23" ? "24" : "12"))
        .toBe(new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium", timeStyle: "short", timeZone: "UTC", hourCycle: cycle,
        }).format(new Date(timestamp)));
    }
  });

  it("normalizes timestamps to UTC and derives calendar dates in the configured zone", () => {
    expect(toUtcIsoString("2026-12-01T08:00:00+01:00")).toBe(
      "2026-12-01T07:00:00.000Z",
    );
    expect(getZonedCalendarDate("2026-12-01T23:30:00Z", "Europe/Berlin")).toBe(
      "2026-12-02",
    );
    expect(() => assertUtcTimestamp("2026-12-01T08:00:00+01:00")).toThrow(/ending in Z/);
    expect(() => toUtcIsoString("2026-12-01T08:00:00")).toThrow(/include a UTC designator/i);
  });

  it("rejects nonexistent daylight-saving local times", () => {
    expect(() =>
      localDateTimeToUtc("2024-03-31T02:30", "Europe/Berlin"),
    ).toThrow(/does not exist/i);
  });

  it("requires explicit disambiguation for repeated daylight-saving local times", () => {
    const localDateTime = "2024-10-27T02:30";

    expect(() => localDateTimeToUtc(localDateTime, "Europe/Berlin")).toThrow(
      /occurs more than once/i,
    );
    expect(localDateTimeToUtc(localDateTime, "Europe/Berlin", {
      disambiguation: "earlier",
    })).toBe("2024-10-27T00:30:00.000Z");
    expect(localDateTimeToUtc(localDateTime, "Europe/Berlin", {
      disambiguation: "later",
    })).toBe("2024-10-27T01:30:00.000Z");
  });
});
