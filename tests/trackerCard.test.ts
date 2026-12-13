// @vitest-environment jsdom

import { createApp, h, nextTick, ref } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import TrackerCard from "../src/components/TrackerCard.vue";
import type { TimerSession } from "../src/services/timerSession";
import { pauseTimerSession, resumeTimerSession } from "../src/services/timerSession";
import type { LocalEventRecord } from "../src/types/localDatabase";
import type { Tracker } from "../src/types/tracker";
import { formatInTimeZone } from "../src/utils/dates";

const tracker: Tracker = {
  id: "exercise",
  label: "Exercise",
  type: "timerange",
  createdAt: "2026-03-01T00:00:00.000Z",
};

const mountedApps: Array<{ app: ReturnType<typeof createApp>; root: HTMLElement }> = [];

function mountCard(
  events: LocalEventRecord[] = [],
  session?: TimerSession,
  cardTracker: Tracker = tracker,
  onTimer?: (action: string) => void,
) {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createApp(TrackerCard, {
    tracker: cardTracker,
    timezone: "UTC",
    events,
    session,
    onTimer,
  });
  app.mount(root);
  mountedApps.push({ app, root });
  return root;
}

afterEach(() => {
  for (const { app, root } of mountedApps.splice(0)) {
    app.unmount();
    root.remove();
  }
  vi.useRealTimers();
});

describe("tracker card", () => {
  it("shows the latest timerange's active duration, excluding pauses", () => {
    const root = mountCard([
      {
        status: "pending",
        event: {
          id: "latest",
          trackerId: tracker.id,
          revision: 1,
          type: "timerange",
          segments: [
            { start: "2026-03-01T09:00:00.000Z", end: "2026-03-01T09:05:00.000Z" },
            { start: "2026-03-01T10:00:00.000Z", end: "2026-03-01T10:01:30.000Z" },
          ],
        },
      },
      {
        status: "committed",
        event: {
          id: "older",
          trackerId: tracker.id,
          revision: 1,
          type: "timerange",
          segments: [
            { start: "2026-02-28T09:00:00.000Z", end: "2026-02-28T11:00:00.000Z" },
          ],
        },
      },
    ]);

    const lastTracked = root.querySelector(".last-tracked span:nth-child(2)")?.textContent;
    expect(lastTracked?.replace(/\s+/g, " ").trim()).toBe(
      `${formatInTimeZone("2026-03-01T10:01:30.000Z", "UTC")} + 00:06:30`,
    );
    expect(root.querySelector(".tracker-card-header")?.textContent).not.toContain("timerange");
  });

  it.each([
    ["Resumed", "2026-03-01T10:00:00.000Z"],
    ["Paused", undefined],
  ])("places the timeline above the timer while %s and keeps Stop functional", (status, activeSegmentStart) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-01T10:10:00.000Z"));
    const onTimer = vi.fn();
    const root = mountCard([], {
      id: "session",
      trackerId: tracker.id,
      revision: 1,
      segments: [
        { start: "2026-03-01T09:00:00.000Z", end: "2026-03-01T09:05:00.000Z" },
      ],
      activeSegmentStart,
    }, tracker, onTimer);

    const statusElement = root.querySelector(".timer-history");
    const timer = root.querySelector(".timer-display");
    expect(root.querySelector(".tracker-card")?.classList.contains("tracker-card-running")).toBe(
      Boolean(activeSegmentStart),
    );
    expect(statusElement?.textContent).toContain(status);
    expect(statusElement?.nextElementSibling).toBe(root.querySelector(".timer-row"));
    expect(timer?.nextElementSibling).toBe(root.querySelector(".timer-actions"));
    const stop = root.querySelector<HTMLButtonElement>(".button-danger");
    expect(stop?.textContent?.trim()).toBe("Stop");
    stop?.click();
    expect(onTimer).toHaveBeenCalledWith("stop");
  });

  it("allows extra-long timer values to scale down", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-05T05:00:00.000Z"));
    const root = mountCard([], {
      id: "session",
      trackerId: tracker.id,
      revision: 1,
      segments: [],
      activeSegmentStart: "2026-03-01T00:00:00.000Z",
    });
    const timer = root.querySelector<HTMLElement>(".timer-display")!;
    expect(timer.textContent?.trim()).toBe("101:00:00");
    expect(Number(timer.style.getPropertyValue("--timer-font-scale"))).toBeCloseTo(8 / 9);
  });

  it("shows each start, pause and resume in chronological order as the session changes", async () => {
    const session = ref<TimerSession>({
      id: "session",
      trackerId: tracker.id,
      revision: 1,
      segments: [],
      activeSegmentStart: "2026-03-01T09:00:07.000Z",
    });
    const root = document.createElement("div");
    document.body.append(root);
    const app = createApp({
      render: () => h(TrackerCard, {
        tracker,
        timezone: "Europe/Berlin",
        events: [],
        session: session.value,
      }),
    });
    app.mount(root);
    mountedApps.push({ app, root });

    function expectHistory(entries: Array<[string, string]>) {
      expect(Array.from(root.querySelectorAll(".timer-history p"), (row) =>
        row.textContent?.replace(/\s+/g, " ").trim(),
      )).toEqual(entries.map(([action, timestamp]) =>
        `${action}: ${new Intl.DateTimeFormat(undefined, {
          dateStyle: "medium",
          timeStyle: "medium",
          timeZone: "Europe/Berlin",
        }).format(new Date(timestamp))}`.replace(/\s+/g, " "),
      ));
    }

    const start = "2026-03-01T09:00:07.000Z";
    const pause = "2026-03-01T09:05:12.000Z";
    const resume = "2026-03-01T09:10:23.000Z";
    const pauseAgain = "2026-03-01T09:15:34.000Z";
    const resumeAgain = "2026-03-01T09:20:45.000Z";
    expectHistory([["Started", start]]);
    expect(root.querySelector(".tracker-card-running")).not.toBeNull();
    session.value = pauseTimerSession(session.value, pause);
    await nextTick();
    expect(root.querySelector(".tracker-card-running")).toBeNull();
    expectHistory([["Started", start], ["Paused", pause]]);
    session.value = resumeTimerSession(session.value, resume);
    await nextTick();
    expect(root.querySelector(".tracker-card-running")).not.toBeNull();
    expectHistory([["Started", start], ["Paused", pause], ["Resumed", resume]]);
    session.value = pauseTimerSession(session.value, pauseAgain);
    await nextTick();
    expectHistory([["Started", start], ["Paused", pause], ["Resumed", resume], ["Paused", pauseAgain]]);
    session.value = resumeTimerSession(session.value, resumeAgain);
    await nextTick();
    expectHistory([
      ["Started", start], ["Paused", pause], ["Resumed", resume],
      ["Paused", pauseAgain], ["Resumed", resumeAgain],
    ]);
  });

  it("uses the chosen clock format in timer history", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const start = "2026-03-01T13:15:00.000Z";
    const app = createApp(TrackerCard, {
      tracker,
      timezone: "UTC",
      hourFormat: "24",
      events: [],
      session: { id: "session", trackerId: tracker.id, revision: 1, segments: [], activeSegmentStart: start },
    });
    app.mount(root);
    mountedApps.push({ app, root });
    expect(root.querySelector(".timer-history")?.textContent)
      .toContain(formatInTimeZone(start, "UTC", "medium", "24"));
  });

  it("does not show a duration for timestamp events", () => {
    const root = mountCard([
      {
        status: "pending",
        event: {
          id: "timestamp",
          trackerId: tracker.id,
          revision: 1,
          type: "timestamp",
          timestamp: "2026-03-01T09:00:00.000Z",
        },
      },
    ], undefined, { ...tracker, type: "timestamp" });
    expect(root.querySelector(".last-tracked span:nth-child(2)")?.textContent).not.toContain("+");
  });

  it.each(["timestamp", "numeric"] as const)(
    "highlights a %s tracker briefly on each valid track",
    async (type) => {
      vi.useFakeTimers();
      const onTrack = vi.fn();
      const root = document.createElement("div");
      document.body.append(root);
      const app = createApp(TrackerCard, {
        tracker: { ...tracker, type, ...(type === "numeric" ? { unit: "kg" } : {}) },
        timezone: "UTC",
        events: [],
        onTrack,
      });
      app.mount(root);
      mountedApps.push({ app, root });

      const button = root.querySelector<HTMLButtonElement>(".button-primary")!;
      if (type === "numeric") {
        expect(button.disabled).toBe(true);
        const input = root.querySelector<HTMLInputElement>("input")!;
        expect(input.nextElementSibling?.textContent).toBe("kg");
        expect(input.parentElement).toBe(button.parentElement);
        input.value = "2.5";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await nextTick();
      } else {
        expect(button.parentElement).toBe(root.querySelector(".tracker-card-header"));
        expect(button.previousElementSibling?.tagName).toBe("H2");
        expect(button.nextElementSibling?.tagName).toBe("DETAILS");
      }

      button.click();
      await nextTick();
      expect(onTrack).toHaveBeenCalledWith(...(type === "numeric" ? [2.5] : []));
      expect(root.querySelector(".tracker-card-highlight")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(50);
      await nextTick();
      expect(root.querySelector(".tracker-card-highlight")).toBeNull();
      button.click();
      await nextTick();
      expect(root.querySelector(".tracker-card-highlight")).not.toBeNull();
    },
  );
});
