import { describe, expect, it } from "vitest";
import {
  aggregateEvents,
  getMonthlyHeatmap,
  getRecordedDailyValues,
} from "../src/services/analysis";
import type { Event } from "../src/types/event";
import type { Tracker } from "../src/types/tracker";

const numericTracker = (
  aggregation: "sum" | "average" | "minimum" | "maximum" | "count" | "latest",
): Tracker => ({
  id: "numeric",
  label: "Temperature",
  type: "numeric",
  aggregation,
  unit: "°C",
  createdAt: "2024-01-01T00:00:00.000Z",
});

describe("local analysis aggregation", () => {
  it("counts timestamp events by their configured local calendar day", () => {
    const tracker: Tracker = {
      id: "timestamp",
      label: "Medication",
      type: "timestamp",
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const events: Event[] = [
      {
        id: "first",
        trackerId: tracker.id,
        revision: 1,
        type: "timestamp",
        timestamp: "2024-03-01T01:00:00.000Z",
      },
      {
        id: "second",
        trackerId: tracker.id,
        revision: 1,
        type: "timestamp",
        timestamp: "2024-03-01T06:00:00.000Z",
      },
      {
        id: "third",
        trackerId: tracker.id,
        revision: 1,
        type: "timestamp",
        timestamp: "2024-03-02T07:00:00.000Z",
      },
    ];

    const buckets = aggregateEvents(
      tracker,
      events,
      "America/Los_Angeles",
      "2024-02-29",
      "2024-03-01",
      "day",
    );

    expect(buckets.map((bucket) => bucket.value)).toEqual([2, 1]);
    expect(buckets.map((bucket) => bucket.eventCount)).toEqual([2, 1]);
  });

  it("applies every numeric aggregation to the same bucket values", () => {
    const events: Event[] = [
      {
        id: "first",
        trackerId: "numeric",
        revision: 1,
        type: "numeric",
        timestamp: "2024-03-04T08:00:00.000Z",
        value: -4,
      },
      {
        id: "second",
        trackerId: "numeric",
        revision: 1,
        type: "numeric",
        timestamp: "2024-03-04T12:00:00.000Z",
        value: 6,
      },
    ];
    const expected = new Map([
      ["sum", 2],
      ["average", 1],
      ["minimum", -4],
      ["maximum", 6],
      ["count", 2],
      ["latest", 6],
    ]);

    for (const [aggregation, value] of expected) {
      const tracker = numericTracker(aggregation as
        | "sum"
        | "average"
        | "minimum"
        | "maximum"
        | "count"
        | "latest");
      const daily = aggregateEvents(
        tracker,
        events,
        "UTC",
        "2024-03-04",
        "2024-03-04",
        "day",
      );
      const monthly = aggregateEvents(
        tracker,
        events,
        "UTC",
        "2024-03-01",
        "2024-03-31",
        "month",
      );

      expect(daily[0].value).toBe(value);
      expect(monthly[0].value).toBe(value);
      expect(daily[0].events).toHaveLength(2);
    }
  });

  it("aggregates large numeric buckets without exceeding the argument limit", () => {
    const events: Event[] = Array.from({ length: 150_000 }, (_, index) => ({
      id: `event-${index}`,
      trackerId: "numeric",
      revision: 1,
      type: "numeric",
      timestamp: "2024-03-04T08:00:00.000Z",
      value: index - 75_000,
    }));

    for (const [aggregation, expected] of [
      ["minimum", -75_000],
      ["maximum", 74_999],
    ] as const) {
      const buckets = aggregateEvents(
        numericTracker(aggregation),
        events,
        "UTC",
        "2024-03-04",
        "2024-03-04",
        "day",
      );

      expect(buckets[0].value).toBe(expected);
    }
  }, 15_000);

  it("splits timerange duration at timezone midnight across a DST transition", () => {
    const tracker: Tracker = {
      id: "timerange",
      label: "Focus",
      type: "timerange",
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const events: Event[] = [
      {
        id: "session",
        trackerId: tracker.id,
        revision: 1,
        type: "timerange",
        segments: [{
          start: "2024-03-30T22:30:00.000Z",
          end: "2024-03-31T01:30:00.000Z",
        }],
      },
    ];

    const daily = aggregateEvents(
      tracker,
      events,
      "Europe/Berlin",
      "2024-03-30",
      "2024-03-31",
      "day",
    );
    const weekly = aggregateEvents(
      tracker,
      events,
      "Europe/Berlin",
      "2024-03-30",
      "2024-03-31",
      "week",
    );

    expect(daily.map((bucket) => bucket.value)).toEqual([
      30 * 60 * 1000,
      150 * 60 * 1000,
    ]);
    expect(weekly[0].value).toBe(180 * 60 * 1000);
    expect(daily.map((bucket) => bucket.eventCount)).toEqual([1, 1]);
    expect(getRecordedDailyValues(tracker, events, "Europe/Berlin", "count").map((bucket) => bucket.value))
      .toEqual([1, 1]);
    expect(getRecordedDailyValues(tracker, events, "Europe/Berlin", "duration").map((bucket) => bucket.value))
      .toEqual([30 * 60 * 1000, 150 * 60 * 1000]);
    expect(aggregateEvents(tracker, events, "Europe/Berlin", "2024-03-30", "2024-03-31", "week", "daily-average")[0].value)
      .toBe(90 * 60 * 1000);
  });

  it("uses daily totals for bar averages and counts empty days", () => {
    const tracker = numericTracker("average");
    const events: Event[] = [
      { id: "a", trackerId: tracker.id, revision: 1, type: "numeric", timestamp: "2024-03-04T08:00:00.000Z", value: 2 },
      { id: "b", trackerId: tracker.id, revision: 1, type: "numeric", timestamp: "2024-03-04T09:00:00.000Z", value: 4 },
    ];
    expect(aggregateEvents(tracker, events, "UTC", "2024-03-04", "2024-03-06", "week", "sum")[0].value).toBe(6);
    expect(aggregateEvents(tracker, events, "UTC", "2024-03-04", "2024-03-06", "week", "daily-average")[0].value).toBe(2);
    expect(getRecordedDailyValues(tracker, events, "UTC", "average")[0].value).toBe(3);
    expect(getRecordedDailyValues(tracker, events, "UTC", "count")[0].value).toBe(2);
  });

  it("uses configured timezone for heatmap dates and preserves negative numeric values", () => {
    const tracker = numericTracker("latest");
    const events: Event[] = [
      {
        id: "negative",
        trackerId: tracker.id,
        revision: 1,
        type: "numeric",
        timestamp: "2024-03-01T00:30:00.000Z",
        value: -2.5,
      },
    ];

    const cells = getMonthlyHeatmap(
      tracker,
      events,
      "America/Los_Angeles",
      2024,
      2,
    );
    const cell = cells.find((item) => item.date === "2024-02-29");

    expect(cell).toMatchObject({
      value: -2.5,
      polarity: "negative",
      intensity: 4,
      eventCount: 1,
    });
    expect(cells.find((item) => item.date === "2024-02-28")?.intensity).toBe(0);
  });

  it("rejects invalid date ranges instead of silently returning misleading values", () => {
    const tracker = numericTracker("sum");
    expect(() =>
      aggregateEvents(tracker, [], "UTC", "2024-02-30", "2024-03-01", "day"),
    ).toThrow(/invalid calendar date/i);
    expect(() =>
      aggregateEvents(tracker, [], "UTC", "2024-03-02", "2024-03-01", "day"),
    ).toThrow(/start date/i);
  });
});
