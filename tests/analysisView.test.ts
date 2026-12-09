// @vitest-environment jsdom

import { createApp, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AnalysisView from "../src/components/AnalysisView.vue";
import { formatCalendarDateLabel } from "../src/services/analysis";
import type { Event } from "../src/types/event";
import type { Tracker } from "../src/types/tracker";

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
    events,
    timezone: "Europe/Berlin",
  });
  app.mount(root);
  mountedApps.push({ app, root });
  return root;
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

  it("shows a useful empty state when no trackers are available", () => {
    const root = mountAnalysisView([]);

    expect(root.querySelector(".analysis-empty h2")?.textContent).toBe(
      "No trackers to analyze",
    );
    expect(root.querySelector(".analysis-toolbar")).toBeNull();
  });

  it("navigates months and shows underlying events for a selected day", async () => {
    const root = mountAnalysisView();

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

  it("groups a custom date range by month and keeps negative numeric values visible", async () => {
    const root = mountAnalysisView();
    root.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')?.click();
    await nextTick();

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
    expect(bar?.getAttribute("aria-label")).toContain("-2 kg");
    expect(bar?.classList.contains("analysis-bar-negative")).toBe(true);
    bar?.click();
    await nextTick();
    expect(root.querySelector(".analysis-details")?.textContent).toContain(
      "Aggregated value: -2 kg",
    );
    expect(root.querySelector(".analysis-details")?.textContent).toContain("2 events");
  });
});
