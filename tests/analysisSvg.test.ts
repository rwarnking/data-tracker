import { describe, expect, it } from "vitest";
import { createBarChartSvg, createHeatmapSvg } from "../src/services/analysisSvg";
import type { AnalysisBucket, HeatmapCell } from "../src/services/analysis";
import type { Tracker } from "../src/types/tracker";

const tracker: Tracker = {
  id: "tracker-1",
  label: "Sleep <&>",
  type: "numeric",
  aggregation: "average",
  createdAt: "2026-12-01T00:00:00.000Z",
};

describe("analysis SVG exports", () => {
  it("escapes tracker labels in standalone heatmap markup", () => {
    const cell: HeatmapCell = {
      key: "2026-12-01",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      value: -2,
      eventCount: 1,
      events: [],
      date: "2026-12-01",
      intensity: 1,
      polarity: "negative",
    };
    const svg = createHeatmapSvg(tracker, "December 2026", [cell]);

    expect(svg).toContain("<svg");
    expect(svg).toContain("Sleep &lt;&amp;&gt;");
    expect(svg).not.toContain("<&>");
  });

  it("exports negative chart values as accessible standalone SVG", () => {
    const bucket: AnalysisBucket = {
      key: "2026-12-01",
      startDate: "2026-12-01",
      endDate: "2026-12-01",
      value: -2,
      eventCount: 1,
      events: [],
    };
    const svg = createBarChartSvg(tracker, [bucket], "day");

    expect(svg).toContain('role="img"');
    expect(svg).toContain("Sleep &lt;&amp;&gt;");
    expect(svg).toContain('fill="#e2757d"');
  });
});
