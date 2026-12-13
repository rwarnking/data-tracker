import { describe, expect, it } from "vitest";
import { createBarChartSvg, createHeatmapSvg, createLineChartSvg } from "../src/services/analysisSvg";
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

  it("exports line values, labels and axes safely", () => {
    const svg = createLineChartSvg({
      minimum: -2,
      maximum: 3,
      zero: 140,
      series: [{
        tracker,
        color: "#61ddc3",
        segments: [[{ x: 55, y: 120, date: "2026-12-01", value: -2 }]],
      }],
    }, "2026-12-01", "2026-12-02", "numeric");
    expect(svg).toContain("Sleep &lt;&amp;&gt;");
    expect(svg).toContain("2026-12-01: -2");
    expect(svg).toContain("2026-12-02");
    expect(svg).toContain('fill="#61ddc3"');
  });
});
