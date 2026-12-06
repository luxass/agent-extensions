import {
  getMarkdownTheme,
  type MessageRenderer,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Box,
  Container,
  Markdown,
  Spacer,
  Text,
  truncateToWidth,
  visibleWidth,
  type Component,
} from "@earendil-works/pi-tui";

import { isSubagentFinished, type SubagentRecord, type SubagentStatus } from "../manager.ts";
import type { SubagentResultDetails } from "../results.ts";
import {
  cleanSubagentText,
  firstSubagentLine,
  showsBackgroundHint,
  subagentActivity,
  subagentSpinnerFrame,
  subagentCounters,
  subagentStatusLabel,
  subagentStatusMark,
} from "./agent-status.ts";

/** One line naming the agent: `Agent explorer · auth-review`. */
export function subagentTitle(
  theme: Theme,
  agentType: string | undefined,
  name: string | undefined,
): string {
  const parts = [agentType, name].filter(Boolean).join(theme.fg("muted", " · "));
  return `${theme.fg("toolTitle", theme.bold("Agent"))}${parts ? ` ${parts}` : ""}`;
}

/** The cleaned answer of a finished run and what the collapsed card shows of it. */
interface AnswerSummary {
  /** The record's result or error, before cleaning. */
  source: string;
  text: string;
  firstLine: string;
  /** Whether the answer has more than one line, so the card offers to expand it. */
  hasMore: boolean;
}

/** Everything a card's lines depend on. The lines are drawn again only when one of these changes. */
interface CardInputs {
  width: number;
  status: SubagentStatus;
  partial: boolean;
  counters: string;
  /** Spinner frame of a running agent, -1 otherwise. */
  spinnerFrame: number;
  /** Activity and Ctrl+B hint of a working agent. */
  activity: string;
  backgroundHint: boolean;
  /** Answer of a finished run. */
  result: string;
  error: string | undefined;
}

function sameInputs(a: CardInputs, b: CardInputs): boolean {
  return (
    a.width === b.width &&
    a.status === b.status &&
    a.partial === b.partial &&
    a.counters === b.counters &&
    a.spinnerFrame === b.spinnerFrame &&
    a.activity === b.activity &&
    a.backgroundHint === b.backgroundHint &&
    a.result === b.result &&
    a.error === b.error
  );
}

/**
 * Live progress, then the outcome and one answer line, expandable to the full answer.
 * It reads the record on every render, so it stays current while the agent works.
 *
 * Pi draws every card in the chat on each frame, and the spinner asks for a frame every 80 ms.
 * A card keeps its lines and returns the same array until something it shows changes, so a
 * finished card costs a comparison per frame.
 */
export class AgentCardBody implements Component {
  private markdown: { text: string; component: Markdown } | undefined;
  private answer: AnswerSummary | undefined;
  private drawn: { inputs: CardInputs; lines: string[] } | undefined;

  private readonly record: () => SubagentRecord | undefined;
  private readonly theme: Theme;
  private readonly expanded: boolean;
  private readonly expandHint: string;
  /** Shown while the agent is unknown, for example before a reloaded session restores it. */
  private readonly fallbackText: string;

  constructor(
    record: () => SubagentRecord | undefined,
    theme: Theme,
    expanded: boolean,
    expandHint: string,
    fallbackText = "",
  ) {
    this.record = record;
    this.theme = theme;
    this.expanded = expanded;
    this.expandHint = expandHint;
    this.fallbackText = fallbackText;
  }

  render(width: number): ReturnType<Component["render"]> {
    const record = this.record();
    if (!record) {
      if (!this.fallbackText) return [];
      return new Text(this.theme.fg("text", this.fallbackText), 0, 0).render(width);
    }
    const finished = isSubagentFinished(record.status);
    const inputs: CardInputs = {
      width,
      status: record.status,
      partial: record.partial,
      counters: subagentCounters(record),
      spinnerFrame: record.status === "running" ? subagentSpinnerFrame() : -1,
      activity: finished ? "" : record.activity,
      backgroundHint: showsBackgroundHint(record),
      result: finished ? record.result : "",
      error: finished ? record.error : undefined,
    };
    if (this.drawn && sameInputs(this.drawn.inputs, inputs)) return this.drawn.lines;
    const lines = finished
      ? this.renderFinished(record, inputs)
      : this.renderWorking(record, inputs);
    this.drawn = { inputs, lines };
    return lines;
  }

  private renderWorking(record: SubagentRecord, inputs: CardInputs): string[] {
    const { theme } = this;
    const { width } = inputs;
    const fit = (line: string) => truncateToWidth(line, width, "…");
    const mark = subagentStatusMark(record, theme);
    const counters = `· ${inputs.counters}`;
    // Mark, space, activity, space, counters. The activity gets what the counters leave.
    const activity = subagentActivity(record, width - 3 - visibleWidth(counters));
    const lines = [fit(`${mark} ${activity} ${theme.fg("dim", counters)}`)];
    if (inputs.backgroundHint) lines.push(fit(theme.fg("dim", "  (ctrl+b to run in background)")));
    return lines;
  }

  private renderFinished(record: SubagentRecord, inputs: CardInputs): string[] {
    const { theme } = this;
    const { width } = inputs;
    const fit = (line: string) => truncateToWidth(line, width, "…");
    const mark = subagentStatusMark(record, theme);
    const lines = [
      fit(`${mark} ${subagentStatusLabel(record)} ${theme.fg("dim", `· ${inputs.counters}`)}`),
    ];
    const answer = this.summarize(record.result || record.error || "");
    if (!answer.text.trim()) return lines;
    if (!this.expanded) {
      const more = answer.hasMore ? ` ${theme.fg("dim", `(${this.expandHint})`)}` : "";
      lines.push(
        fit(
          `  ${theme.fg(record.error && !record.result ? "error" : "text", answer.firstLine)}${more}`,
        ),
      );
      return lines;
    }
    if (this.markdown?.text !== answer.text) {
      this.markdown = {
        text: answer.text,
        component: new Markdown(answer.text, 2, 0, getMarkdownTheme()),
      };
    }
    return [...lines, ...this.markdown.component.render(width)];
  }

  /** Cleans a run's answer once, not on every frame. */
  private summarize(source: string): AnswerSummary {
    if (this.answer?.source !== source) {
      const text = cleanSubagentText(source);
      this.answer = {
        source,
        text,
        firstLine: firstSubagentLine(text),
        hasMore: text.trim().includes("\n"),
      };
    }
    return this.answer;
  }

  invalidate(): void {
    this.markdown = undefined;
    this.drawn = undefined;
  }
}

/** Renders delivered background results as the same card, inside a message block. */
export const renderSubagentResultMessage: MessageRenderer<SubagentResultDetails> = (
  message,
  options,
  theme,
) => {
  const records = message.details?.records ?? [];
  if (!records.length) return undefined;
  const box = new Box(options.outputPad, 1, (text) => theme.bg("customMessageBg", text));
  const hint = options.keyHint("app.tools.expand", "to expand");
  records.forEach((record, index) => {
    if (index > 0) box.addChild(new Spacer(1));
    box.addChild(new Text(subagentTitle(theme, record.agentType, record.name), 0, 0));
    box.addChild(new AgentCardBody(() => record, theme, options.expanded, hint));
  });
  return box;
};

/** Empty component for a slot that has nothing to show. */
export function emptyComponent(): Component {
  return new Container();
}
