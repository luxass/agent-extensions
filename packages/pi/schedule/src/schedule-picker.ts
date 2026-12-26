import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  isKeyRelease,
  matchesKey,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

import type { PendingJob } from "./jobs.ts";
import { formatScheduleDue, formatScheduleDuration } from "./time.ts";
import { scheduledJobLine } from "./tools.ts";

function scheduleRow(job: PendingJob, now: number) {
  if ("command" in job) {
    const left = `${formatScheduleDuration(job.deadline - now)} left`;
    return {
      name: job.name,
      when: left,
      brief: left,
      kind: `watch ${job.trigger}`,
      note: job.match ? `matching ${JSON.stringify(job.match)}` : "",
    };
  }
  return {
    name: job.name,
    when: formatScheduleDue(job.dueAt, now),
    brief: job.dueAt > now ? `in ${formatScheduleDuration(job.dueAt - now)}` : "due",
    kind: job.every ? `every ${formatScheduleDuration(job.every)}` : "once",
    note: job.skipIfLate ? `skip if ${formatScheduleDuration(job.skipIfLate)} late` : "",
  };
}

type ScheduleRow = ReturnType<typeof scheduleRow>;

function renderScheduleRows(
  rows: ScheduleRow[],
  selected: number,
  pageSize: number,
  width: number,
  theme: Theme,
) {
  // Size the columns across all pages so they stay put as the selection moves.
  const widest = (key: keyof ScheduleRow) => Math.max(...rows.map((row) => visibleWidth(row[key])));
  const names = widest("name");
  const kinds = widest("kind");
  // Allow for the selection arrow and two spaces between columns. Drop the clock
  // before the countdown, then the last column if the pane is very narrow.
  const room = width - kinds - 6;
  const time = widest("when") + Math.min(names, 18) <= room ? "when" : "brief";
  const times = widest(time);
  const showKind = times + Math.min(names, 10) <= room;
  const nameWidth = Math.max(4, Math.min(names, width - 4 - times - (showKind ? kinds + 2 : 0)));
  const start = Math.max(0, Math.min(selected - Math.floor(pageSize / 2), rows.length - pageSize));
  const lines = rows.slice(start, start + pageSize).map((row, index) => {
    const active = start + index === selected;
    const name = truncateToWidth(row.name, nameWidth, "…", true);
    const prefix = active
      ? theme.fg("accent", theme.bold(`→ ${name}`))
      : theme.fg("text", `  ${name}`);
    const when = truncateToWidth(row[time], times, "…", true);
    const kind = showKind ? `  ${row.kind}` : "";
    return `${prefix}  ${theme.fg(active ? "accent" : "text", when)}${theme.fg("muted", kind)}`;
  });
  const row = rows[selected]!;
  const note = [showKind ? "" : row.kind, row.note].filter(Boolean).join(" · ");
  return { lines, note };
}

function wrapJobText(value: string, width: number): string[] {
  return stripTerminalSequences(value)
    .replaceAll("\t", "    ")
    .split(/\r\n?|\n/)
    .flatMap((line) => wrapTextWithAnsi(replaceControlCharacters(line), width));
}

function previewLines(lines: string[], width: number, count: number): string[] {
  const preview = lines.slice(0, count);
  if (lines.length > count) {
    preview[count - 1] = `${truncateToWidth(preview[count - 1]!, width - 1, "")}…`;
  }
  while (preview.length < count) preview.push("");
  return preview;
}

/**
 * Keep the selected job separate from its clipped label. Only Enter in the list
 * returns a job for confirmation. Reading its command or prompt never selects it.
 */
export async function pickScheduledJob(ctx: ExtensionContext, jobs: readonly PendingJob[]) {
  if (ctx.mode !== "tui") {
    // RPC clients support dialogs, not custom terminal components.
    const now = Date.now();
    const lines = jobs.map((job) => scheduledJobLine(job, now));
    const choice = await ctx.ui.select("Scheduled jobs · choose one to cancel", lines);
    return choice === undefined ? undefined : jobs[lines.indexOf(choice)];
  }

  return ctx.ui.custom<PendingJob | undefined>((tui, theme, keys, done) => {
    let selected = 0;
    let expanded = false;
    let top = 0;
    let pageSize = 1;
    let maxTop = 0;
    let content:
      | { job: PendingJob; width: number; preview: string[]; details: string[] }
      | undefined;
    const confirm = keys.getKeys("tui.select.confirm")[0] ?? "";
    const cancel = keys.getKeys("tui.select.cancel")[0]?.replace("escape", "esc") ?? "";
    const muted = (text: string) => theme.fg("muted", text);
    const label = (text: string) => theme.fg("accent", theme.bold(text));
    const rule = (length: number) => theme.fg("borderMuted", "─".repeat(Math.max(0, length)));

    return {
      capturesViewportInput: true,
      invalidate() {
        content = undefined;
      },
      render(width) {
        const job = jobs[selected]!;
        const now = Date.now();
        const rows = jobs.map((item) => scheduleRow(item, now));
        const row = rows[selected]!;
        const inner = Math.max(1, width - 2);
        const textWidth = Math.max(1, inner - 2);
        const watch = "command" in job;
        const heading = label(watch ? "Command" : "Prompt");
        if (content?.job !== job || content.width !== textWidth) {
          const preview = wrapJobText(watch ? job.command : job.prompt, textWidth);
          const details = [heading, ...preview];
          if (watch) details.push("", label("Prompt"), ...wrapJobText(job.prompt, textWidth));
          content = { job, width: textWidth, preview, details };
        }

        // Leave space for Pi's footer, the title, the key hints and the bottom border.
        const gap = tui.terminal.rows >= 18 ? [""] : [];
        const room = Math.max(1, tui.terminal.rows - 8 - gap.length * 2);
        let title: string;
        let position: string;
        let body: string[];
        let hints: string;
        if (expanded) {
          title = "Job details";
          const info = [row.when, row.kind, row.note].filter(Boolean).join(" · ");
          const lines = [
            ...wrapJobText(job.name, textWidth).map(label),
            ...wrapJobText(info, textWidth).map(muted),
            "",
            ...content.details,
          ];
          pageSize = room;
          maxTop = Math.max(0, lines.length - pageSize);
          top = Math.min(top, maxTop);
          body = lines.slice(top, top + pageSize).map((line) => `  ${line}`);
          position = maxTop ? `${top + 1}–${top + pageSize}/${lines.length}` : "";
          hints = `${cancel} back` + (maxTop ? "  ↑↓ scroll  pgup/pgdn page" : "");
        } else {
          title = "Scheduled jobs";
          position = `${selected + 1}/${jobs.length}`;
          // Keep three jobs in sight when possible, plus a heading and up to three preview lines.
          const count = room < 4 ? 0 : Math.max(1, Math.min(3, room - 5));
          pageSize = Math.min(10, count ? room - count - 2 : room);
          const { lines, note } = renderScheduleRows(rows, selected, pageSize, inner, theme);
          body = lines;
          if (count) {
            body.push("", `  ${heading}${note ? muted(` · ${note}`) : ""}`);
            for (const line of previewLines(content.preview, textWidth, count))
              body.push(`  ${line}`);
          }
          const view = watch ? "full command" : "full prompt";
          hints = `↑↓ navigate  space ${view}  ${confirm} cancel job…  ${cancel} close`;
          if (visibleWidth(hints) > inner) hints = `space view ${confirm} cancel… ${cancel} exit`;
        }
        const titleWidth = Math.max(1, inner - visibleWidth(position) - 4);
        const name = truncateToWidth(title, titleWidth, "…");
        const header = `${label(name)} ${rule(titleWidth - visibleWidth(name) + 2)} ${muted(position)}`;
        return [header, ...gap, ...body, ...gap, muted(hints), rule(inner)].map((line) =>
          truncateToWidth(` ${line}`, width, "…"),
        );
      },
      handleInput(data) {
        if (isKeyRelease(data)) return;
        if (keys.matches(data, "tui.select.cancel")) {
          if (!expanded) return done(undefined);
          expanded = false;
        } else if (matchesKey(data, "space")) {
          expanded = !expanded;
          top = 0;
        } else if (!expanded && keys.matches(data, "tui.select.confirm")) {
          return done(jobs[selected]);
        } else {
          let next = expanded ? top : selected;
          const last = expanded ? maxTop : jobs.length - 1;
          if (keys.matches(data, "tui.select.up") || data === "k") next--;
          else if (keys.matches(data, "tui.select.down") || data === "j") next++;
          else if (keys.matches(data, "tui.select.pageUp")) next -= pageSize;
          else if (keys.matches(data, "tui.select.pageDown")) next += pageSize;
          else if (matchesKey(data, "home")) next = 0;
          else if (matchesKey(data, "end")) next = last;
          else return;
          next = Math.min(last, Math.max(0, next));
          if (expanded) top = next;
          else selected = next;
        }
        tui.requestRender();
      },
    };
  });
}
