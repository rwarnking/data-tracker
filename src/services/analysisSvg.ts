import { scaleLinear } from "d3-scale";
import type { Tracker } from "../types/tracker";
import {
  formatAnalysisValue,
  formatCalendarDateLabel,
  type AnalysisBucket,
  type HeatmapCell,
} from "./analysis";

const POSITIVE_COLORS = ["#202936", "#1d5e54", "#238a70", "#2fb08b", "#61ddc3"];
const NEGATIVE_COLORS = ["#202936", "#663b49", "#944654", "#c65a63", "#ff8585"];

export function createHeatmapSvg(
  tracker: Tracker,
  monthLabel: string,
  cells: readonly HeatmapCell[],
): string {
  const rows = Math.ceil(cells.length / 7);
  const cellSize = 31;
  const gap = 6;
  const left = 72;
  const top = 72;
  const width = left + 7 * cellSize + 6 * gap + 26;
  const height = top + rows * cellSize + (rows - 1) * gap + 24;
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const dayLabels = weekdays.map((weekday, index) =>
    `<text x="${left + index * (cellSize + gap) + cellSize / 2}" y="57" text-anchor="middle" class="weekday">${weekday}</text>`,
  );
  const dayCells = cells.map((cell, index) => {
    if (!cell.date) {
      return "";
    }
    const column = index % 7;
    const row = Math.floor(index / 7);
    const x = left + column * (cellSize + gap);
    const y = top + row * (cellSize + gap);
    const color = getHeatmapColor(cell);
    const dateLabel = formatCalendarDateLabel(cell.date, {
      month: "long",
      day: "numeric",
      year: "numeric",
    });
    const valueLabel = formatAnalysisValue(tracker, cell.value);
    return `<g><title>${escapeXml(`${dateLabel}: ${valueLabel}`)}</title><rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="6" fill="${color}"/><text x="${x + cellSize / 2}" y="${y + 20}" text-anchor="middle" class="day">${Number(cell.date.slice(-2))}</text></g>`;
  });

  return wrapSvg(
    width,
    height,
    `${tracker.label} heatmap · ${monthLabel}`,
    `<text x="${left}" y="30" class="heading">${escapeXml(tracker.label)}</text><text x="${left}" y="48" class="subheading">${escapeXml(monthLabel)}</text>${dayLabels.join("")}${dayCells.join("")}`,
  );
}

export function createBarChartSvg(
  tracker: Tracker,
  buckets: readonly AnalysisBucket[],
  groupBy: string,
): string {
  const chartTop = 55;
  const chartBottom = 290;
  const chartLeft = 62;
  const columnWidth = 56;
  const width = Math.max(620, chartLeft + buckets.length * columnWidth + 18);
  const height = 370;
  const minimum = buckets.reduce((value, bucket) => Math.min(value, bucket.value), 0);
  const maximum = buckets.reduce((value, bucket) => Math.max(value, bucket.value), 0);
  const scaleMaximum = maximum === minimum ? maximum + 1 : maximum;
  const yScale = scaleLinear()
    .domain([minimum, scaleMaximum])
    .range([chartBottom, chartTop]);
  const zeroY = yScale(0);
  const bars = buckets.map((bucket, index) => {
    const x = chartLeft + index * columnWidth + 11;
    const y = yScale(bucket.value);
    const barTop = Math.min(y, zeroY);
    const barHeight = Math.abs(y - zeroY);
    const color = tracker.type === "numeric" && bucket.value < 0
      ? "#e2757d"
      : "#32bea3";
    const dateLabel = formatCalendarDateLabel(bucket.startDate, {
      month: "short",
      day: "numeric",
    });
    return `<g><title>${escapeXml(`${dateLabel}: ${formatAnalysisValue(tracker, bucket.value)}`)}</title><rect x="${x}" y="${barTop}" width="34" height="${Math.max(1, barHeight)}" rx="5" fill="${color}"/><text x="${x + 17}" y="315" text-anchor="middle" class="axis-label">${escapeXml(dateLabel)}</text></g>`;
  });
  const title = `${tracker.label} · grouped by ${groupBy}`;
  const contents =
    `<text x="${chartLeft}" y="29" class="heading">${escapeXml(tracker.label)}</text>` +
    `<text x="${chartLeft}" y="47" class="subheading">${escapeXml(groupBy)}</text>` +
    `<line x1="${chartLeft}" y1="${zeroY}" x2="${width - 16}" y2="${zeroY}" class="axis"/>` +
    bars.join("");

  return wrapSvg(width, height, title, contents);
}

function getHeatmapColor(cell: HeatmapCell): string {
  const colors = cell.polarity === "negative" ? NEGATIVE_COLORS : POSITIVE_COLORS;
  return colors[Math.min(cell.intensity, colors.length - 1)];
}

function wrapSvg(width: number, height: number, title: string, contents: string): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title">`,
    `<title id="title">${escapeXml(title)}</title>`,
    `<style>text{font-family:Arial,sans-serif;fill:#e8edf5}.heading{font-size:18px;font-weight:700}.subheading,.weekday,.axis-label{font-size:11px;fill:#9ba8b8}.day{font-size:11px}.axis{stroke:#778596;stroke-width:1}</style>`,
    `<rect width="100%" height="100%" fill="#10151d"/>`,
    contents,
    "</svg>",
  ].join("");
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
