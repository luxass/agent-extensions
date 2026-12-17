import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import type { DashboardPage } from "./dashboard.ts";

type Section = DashboardPage["sections"][number];

function cell(text: string, width: number, right = false) {
  if (width <= 0) return "";
  const clipped = truncateToWidth(text, width, "…");
  const space = " ".repeat(Math.max(0, width - visibleWidth(clipped)));
  return right ? space + clipped : clipped + space;
}

function bar(amount: number, peak: number, width: number) {
  if (!peak || !amount) return " ".repeat(width);
  // A half-height bar leaves a visible gap between adjacent table rows.
  const length = Math.max(1, Math.round((amount / peak) * width));
  return cell("▄".repeat(length), width);
}

function sectionLines(section: Section, width: number, theme?: Theme) {
  const { rows, columns } = section;
  const muted = (text: string) => theme?.fg("muted", text) ?? text;
  const accent = (text: string) => theme?.fg("accent", text) ?? text;
  const peak = rows.reduce((max, row) => Math.max(max, row.amount ?? 0), 0);
  const valueWidth = Math.min(
    Math.floor(width / 3),
    rows.reduce(
      (max, row) => Math.max(max, visibleWidth(row.value)),
      visibleWidth(columns?.[1] ?? ""),
    ),
  );
  const detailWidth = Math.min(
    Math.floor(width / 3),
    rows.reduce(
      (max, row) => Math.max(max, visibleWidth(row.detail ?? "")),
      visibleWidth(columns?.[0] ?? ""),
    ),
  );
  const space = width - valueWidth - 2 - (detailWidth ? detailWidth + 2 : 0);
  const longest = rows.reduce((max, row) => Math.max(max, visibleWidth(row.label)), 0);
  const bars = peak > 0 && space >= longest + 8 ? space - longest - 2 : 0;
  const labelWidth = space - (bars ? bars + 2 : 0);
  const heading = columns
    ? cell(section.title, space) +
      "  " +
      cell(columns[0], detailWidth, true) +
      "  " +
      cell(columns[1], valueWidth, true)
    : section.title;
  const lines = [theme?.bold(heading) ?? heading];
  for (const row of rows) {
    const label = cell(row.label, labelWidth);
    const graph = bars ? "  " + accent(bar(row.amount ?? 0, peak, bars)) : "";
    const detail = detailWidth ? "  " + cell(row.detail ?? "", detailWidth, true) : "";
    const value = cell(row.value, valueWidth, true);
    lines.push(
      label + graph + (columns ? detail : muted(detail)) + "  " + (columns ? value : accent(value)),
    );
  }
  return lines;
}

/** Compose the native report in terminal columns, including wide and styled labels. */
export function dashboardLines(page: DashboardPage, width: number, theme?: Theme) {
  const lines: string[] = [];
  const count = Math.max(1, Math.min(page.metrics.length, Math.floor(width / 17)));
  const size = Math.floor(width / count);
  for (let i = 0; i < page.metrics.length; i += count) {
    const group = page.metrics.slice(i, i + count);
    const labels = group.map(([label]) => cell(label, size)).join("");
    const values = group.map(([, value]) => cell(value, size)).join("");
    lines.push(theme?.fg("muted", labels) ?? labels, theme?.bold(values) ?? values);
  }
  for (let i = 0; i < page.sections.length; i++) {
    const section = page.sections[i]!;
    if (lines.length) lines.push("");
    const next = page.sections[i + 1];
    if (width >= 88 && section.pair && next) {
      const half = Math.floor((width - 4) / 2);
      const left = sectionLines(section, half, theme);
      const right = sectionLines(next, half, theme);
      for (let j = 0; j < Math.max(left.length, right.length); j++) {
        lines.push(cell(left[j] ?? "", half) + "    " + (right[j] ?? ""));
      }
      i++;
    } else {
      lines.push(...sectionLines(section, width, theme));
    }
  }
  return lines.map((line) => truncateToWidth(line, width));
}
