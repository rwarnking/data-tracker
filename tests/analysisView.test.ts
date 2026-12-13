// @vitest-environment jsdom

import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AnalysisView from "../src/components/AnalysisView.vue";
import { formatCalendarDateLabel } from "../src/services/analysis";
import type { Event } from "../src/types/event";
import type { Tracker } from "../src/types/tracker";
import { formatInTimeZone } from "../src/utils/dates";

const numericTracker: Tracker = {
  id: "weight",
  label: "Weight",
  type: "numeric",
  aggregation: "average",
  unit: "kg",
  createdAt: "2026-03-01T00:00:00.000Z",
};

const events: Event[] = [
  {
    id: "first",
    trackerId: numericTracker.id,
    revision: 1,
    type: "numeric",
    timestamp: "2026-03-02T09:00:00.000Z",
    value: -5,
  },
  {
    id: "second",
    trackerId: numericTracker.id,
    revision: 1,
    type: "numeric",
    timestamp: "2026-03-04T09:00:00.000Z",
    value: 1,
  },
];

const mountedApps: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];

function mountAnalysisView(trackers: readonly Tracker[] = [numericTracker]) {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp(AnalysisView, {
    trackers,
    records: events.map((event) => ({ event, status: "pending" as const })),
    activity: [],
    timezone: "Europe/Berlin",
  });
  app.mount(root);
  mountedApps.push({ app, root });
  return root;
}

async function selectView(root: HTMLElement, label: string) {
  const button = Array.from(root.querySelectorAll<HTMLButtonElement>(".analysis-view-switch button"))
    .find((item) => item.textContent?.trim() === label);
  if (!button) throw new Error(`Missing view: ${label}`);
  button.click();
  await nextTick();
}

describe("analysis view", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));
  });

  afterEach(() => {
    for (const { app, root } of mountedApps.splice(0)) {
      app.unmount();
      root.remove();
    }
    vi.useRealTimers();
  });

  it("shows a useful empty state when no trackers are available", async () => {
    const root = mountAnalysisView([]);

    await selectView(root, "Calendar");
    expect(root.querySelector(".analysis-empty h2")?.textContent).toBe(
      "No trackers to analyze",
    );
    expect(root.querySelector(".analysis-toolbar")).not.toBeNull();
  });

  it("navigates months and shows underlying events for a selected day", async () => {
    const root = mountAnalysisView();

    await selectView(root, "Calendar");
    expect(root.querySelector(".month-navigation h3")?.textContent).toBe(
      formatCalendarDateLabel("2026-03-01", { month: "long", year: "numeric" }),
    );
    const dayButton = Array.from(root.querySelectorAll<HTMLButtonElement>(".heatmap-day"))
      .find((button) => button.textContent?.trim() === "2");
    expect(dayButton).toBeDefined();
    dayButton?.click();
    await nextTick();

    expect(root.querySelector(".analysis-details")?.textContent).toContain("1 event");
    expect(root.querySelector(".analysis-event-list")?.textContent).toContain("kg");
    expect(dayButton?.getAttribute("aria-pressed")).toBe("true");

    root.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')?.click();
    await nextTick();
    expect(root.querySelector(".month-navigation h3")?.textContent).toBe(
      formatCalendarDateLabel("2026-04-01", { month: "long", year: "numeric" }),
    );
  });

  it("uses the selected clock format for event details", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const app = createApp(AnalysisView, {
      trackers: [numericTracker],
      records: events.map((event) => ({ event, status: "pending" as const })),
      activity: [],
      timezone: "UTC",
      hourFormat: "24",
    });
    app.mount(root);
    mountedApps.push({ app, root });
    await selectView(root, "Calendar");
    Array.from(root.querySelectorAll<HTMLButtonElement>(".heatmap-day"))
      .find((button) => button.textContent?.trim() === "2")?.click();
    await nextTick();
    expect(root.querySelector(".analysis-event-list")?.textContent)
      .toContain(formatInTimeZone("2026-03-02T09:00:00.000Z", "UTC", "short", "24"));
  });

  it("groups a custom date range by month and keeps negative numeric values visible", async () => {
    const root = mountAnalysisView();
    await selectView(root, "Bar chart");

    const grouping = root.querySelector<HTMLSelectElement>('select[aria-label="Group chart by"]');
    expect(grouping).not.toBeNull();
    if (grouping) {
      grouping.value = "month";
      grouping.dispatchEvent(new Event("change", { bubbles: true }));
    }
    for (const [label, value] of [
      ["Chart start date", "2026-03-01"],
      ["Chart end date", "2026-03-31"],
    ]) {
      const input = root.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      expect(input).not.toBeNull();
      if (input) {
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    await nextTick();

    const bar = root.querySelector<HTMLButtonElement>(".analysis-bar-button");
    expect(bar?.getAttribute("aria-label")).toContain("-4 kg");
    expect(bar?.classList.contains("analysis-bar-negative")).toBe(true);
    bar?.click();
    await nextTick();
    expect(root.querySelector(".analysis-details")?.textContent).toContain(
      "Aggregated value: -4 kg",
    );
    expect(root.querySelector(".analysis-details")?.textContent).toContain("2 events");
    const aggregation = root.querySelector<HTMLSelectElement>('select[aria-label="Bar aggregation"]')!;
    aggregation.value = "daily-average";
    aggregation.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    const expectedAverage = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(-4 / 31);
    expect(root.querySelector(".analysis-bar-button")?.getAttribute("aria-label")).toContain(`${expectedAverage} kg`);
  });

  it("filters table rows and keeps committed events immutable", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const second: Tracker = { id: "water", label: "Water", type: "timestamp", createdAt: "2026-03-01T00:00:00.000Z" };
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const app = createApp(AnalysisView, {
      trackers: [numericTracker, second],
      records: [
        { event: events[0], status: "pending" },
        { event: { id: "water-event", trackerId: "water", revision: 1, type: "timestamp", timestamp: "2026-03-02T12:00:00.000Z" }, status: "committed" },
      ],
      activity: [],
      timezone: "UTC",
      onEdit,
      onDelete,
    });
    app.mount(root);
    mountedApps.push({ app, root });
    expect(root.querySelectorAll(".history-table tbody tr")).toHaveLength(2);
    expect(root.querySelector('[aria-label="Pending sync"]')).not.toBeNull();
    const time = root.querySelector<HTMLTimeElement>(".history-table time")!;
    expect(time.getAttribute("aria-label")).toBe(formatInTimeZone("2026-03-02T12:00:00.000Z", "UTC"));
    expect(time.querySelector(".history-short-label")?.textContent?.trim())
      .toBe(new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeZone: "UTC" })
        .format(new Date("2026-03-02T12:00:00.000Z")));
    const dialog = root.querySelector<HTMLDialogElement>(".history-detail-dialog")!;
    dialog.showModal = vi.fn();
    dialog.close = vi.fn();
    const details = Array.from(root.querySelectorAll<HTMLButtonElement>(".history-menu button"))
      .find((button) => button.textContent?.trim() === "View details")!;
    details.click();
    await nextTick();
    expect(dialog.showModal).toHaveBeenCalled();
    expect(dialog.textContent).toContain("Water");
    expect(dialog.textContent).toContain(formatInTimeZone("2026-03-02T12:00:00.000Z", "UTC"));
    expect(dialog.textContent).toContain("Committed");
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dialog.close).toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('button[aria-label="Edit Weight"]')?.click();
    root.querySelector<HTMLButtonElement>('button[aria-label="Delete Weight"]')?.click();
    expect(onEdit).toHaveBeenCalledWith(events[0]);
    expect(onDelete).toHaveBeenCalledWith("first");
    const filter = root.querySelector<HTMLSelectElement>('select[aria-label="Filter by tracker"]')!;
    filter.value = "water";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(root.querySelectorAll(".history-table tbody tr")).toHaveLength(1);
    expect(root.querySelector(".history-table tbody")?.textContent).toContain("Water");
    expect(root.querySelector<HTMLButtonElement>('button[aria-label="Edit Water"]')?.disabled).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('button[aria-label="Delete Water"]')?.disabled).toBe(true);
  });

  it("replaces the pending label with a dot before truncating event fields", async () => {
    const root = mountAnalysisView();
    const table = root.querySelector<HTMLTableElement>(".history-table")!;
    Object.defineProperty(table, "clientWidth", { configurable: true, value: 700 });
    const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"));
    for (const row of rows) {
      const cells = row.querySelectorAll<HTMLElement>(".history-cell-text");
      for (const cell of Array.from(cells)) {
        Object.defineProperty(cell, "clientWidth", { configurable: true, value: 150 });
        vi.spyOn(cell.querySelector<HTMLElement>(".history-cell-content")!, "getBoundingClientRect")
          .mockReturnValue(new DOMRect(0, 0, 50, 20));
      }
      vi.spyOn(row.querySelector<HTMLElement>(".history-wide-label")!, "getBoundingClientRect")
        .mockReturnValue(new DOMRect(0, 0, 50, 20));
    }

    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(table.querySelector(".status-pending")?.textContent).toContain("Pending");
    expect(root.querySelector(".history-status-legend")).toBeNull();

    const label = rows[1].querySelector<HTMLElement>(".history-cell-text")!;
    Object.defineProperty(label, "clientWidth", { configurable: true, value: 40 });
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(table.querySelector(".status-pending")).toBeNull();
    expect(table.querySelector(".history-pending-dot")).not.toBeNull();
    expect(root.querySelector(".history-status-legend")).not.toBeNull();

    Object.defineProperty(label, "clientWidth", { configurable: true, value: 150 });
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(table.querySelector(".status-pending")).not.toBeNull();

    const fullDate = rows[1].querySelector<HTMLElement>(".history-wide-label")!;
    vi.mocked(fullDate.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 160, 20));
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(table.querySelector(".history-pending-dot")).not.toBeNull();

    vi.mocked(fullDate.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 50, 20));
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(table.querySelector(".status-pending")).not.toBeNull();
  });

  it("switches timerange calendar counts and duration", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const timer: Tracker = { id: "timer", label: "Focus", type: "timerange", createdAt: "2026-03-01T00:00:00.000Z" };
    const app = createApp(AnalysisView, {
      trackers: [timer],
      records: [{
        status: "pending",
        event: { id: "session", trackerId: timer.id, revision: 1, type: "timerange", segments: [{ start: "2026-03-02T23:30:00.000Z", end: "2026-03-03T00:30:00.000Z" }] },
      }],
      activity: [],
      timezone: "UTC",
    });
    app.mount(root);
    mountedApps.push({ app, root });
    await selectView(root, "Calendar");
    const days = () => Array.from(root.querySelectorAll<HTMLButtonElement>(".heatmap-day"));
    expect(days().find((element) => element.textContent?.trim() === "2")?.getAttribute("aria-label")).toContain("30m");
    const metric = root.querySelector<HTMLSelectElement>('select[aria-label="Calendar metric"]')!;
    metric.value = "count";
    metric.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    for (const date of ["2", "3"]) {
      expect(days().find((element) => element.textContent?.trim() === date)?.getAttribute("aria-label")).toContain("1 event");
    }
  });

  it("switches numeric calendar metrics and scales colors against all recorded days", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const app = createApp(AnalysisView, {
      trackers: [numericTracker],
      records: [
        ...events.map((event) => ({ event, status: "pending" as const })),
        { event: { ...events[1], id: "older", timestamp: "2026-02-01T09:00:00.000Z", value: 20 }, status: "committed" as const },
      ],
      activity: [],
      timezone: "UTC",
    });
    app.mount(root);
    mountedApps.push({ app, root });
    await selectView(root, "Calendar");
    expect(root.querySelector(".heatmap-maxima")?.textContent).toContain("20 kg");
    const day = Array.from(root.querySelectorAll<HTMLButtonElement>(".heatmap-day"))
      .find((element) => element.textContent?.trim() === "4")!;
    expect(day.classList.contains("heatmap-positive-1")).toBe(true);
    const metric = root.querySelector<HTMLSelectElement>('select[aria-label="Calendar metric"]')!;
    metric.value = "count";
    metric.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(day.getAttribute("aria-label")).toContain("1 event");
    expect(root.querySelector(".heatmap-maxima")?.textContent).toContain("1 event");
  });

  it("shows all trackers of the selected type in the line chart", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const other: Tracker = { ...numericTracker, id: "height", label: "Height", unit: "cm" };
    const app = createApp(AnalysisView, {
      trackers: [numericTracker, other],
      records: [
        ...events.map((event) => ({ event, status: "pending" as const })),
        { event: { ...events[1], id: "height-event", trackerId: "height", value: 180 }, status: "pending" as const },
      ],
      activity: [],
      timezone: "UTC",
    });
    app.mount(root);
    mountedApps.push({ app, root });
    await selectView(root, "Line chart");
    const type = root.querySelector<HTMLSelectElement>('select[aria-label="Select tracker type"]')!;
    type.value = "numeric";
    type.dispatchEvent(new Event("change", { bubbles: true }));
    await nextTick();
    expect(root.querySelectorAll(".line-legend li")).toHaveLength(2);
    expect(root.querySelector(".line-legend")?.textContent).toContain("Height (cm)");
    expect(root.querySelectorAll(".line-chart circle").length).toBe(3);
    expect(root.querySelector(".line-chart polyline")?.getAttribute("points")?.trim().split(/\s+/)).toHaveLength(2);
    expect(root.querySelector(".analysis-export")).toBe(root.querySelector(".analysis-view")?.lastElementChild);
  });
});
