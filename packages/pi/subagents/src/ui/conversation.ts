import {
  AssistantMessageComponent,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  getMarkdownTheme,
  ToolExecutionComponent,
  UserMessageComponent,
  type AgentSession,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Text,
  truncateToWidth,
  visibleWidth,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";

import type { SubagentManager, SubagentRecord } from "../manager.ts";
import { subagentMessageText } from "../message-text.ts";
import { cleanSubagentText, cleanSubagentValue } from "./agent-status.ts";

type TranscriptMessage = AgentSession["messages"][number];
/** Whatever ToolExecutionComponent accepts to draw a call: a tool definition or its renderers. */
type ToolDrawing = ConstructorParameters<typeof ToolExecutionComponent>[4];

// Pi's chat marks some lines with OSC sequences. Inside a framed pane they break the frame.
// oxlint-disable-next-line no-control-regex -- removing OSC terminal sequences is the point.
const OSC_SEQUENCES = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

interface Block {
  component: Component;
  toolCallId?: string;
  /** The lines the component returned last, and the same lines without OSC sequences. */
  drawn?: { source: readonly string[]; lines: readonly string[] };
}

/** The transcript lines of one tool call, so the tool cursor can scroll to it. */
interface ToolRow {
  start: number;
  end: number;
  toolCallId: string;
}

/** The transcript as last laid out, kept while no block draws different lines. */
interface Layout {
  width: number;
  selectedToolId: string | undefined;
  blocks: readonly Block[];
  parts: (readonly string[])[];
  lines: readonly string[];
  toolRows: ToolRow[];
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

/**
 * Whether two transcripts hold the same message at one position. A saved conversation is read
 * from its file, so its messages are new objects with the same role and time as the live ones.
 */
function sameMessage(a: TranscriptMessage | undefined, b: TranscriptMessage | undefined): boolean {
  return a === b || (a?.role === b?.role && a?.timestamp === b?.timestamp);
}

/**
 * Read-only conversation of one agent, drawn with Pi's own message and tool components.
 * It follows new output while at the bottom and counts what arrives while scrolled up.
 *
 * Messages within a run are only appended, so the components of earlier messages are kept with
 * their Markdown and highlighting caches, and only new messages get components. The whole
 * transcript is built again only for another agent or run, or after compaction.
 */
export class SubagentConversation {
  private blocks: Block[] = [];
  private tools = new Map<string, ToolExecutionComponent>();
  private toolRows: ToolRow[] = [];
  private layout: Layout | undefined;
  /** The agent and run the blocks belong to, as `<id>:<run>`. */
  private builtRun: string | undefined;
  /** How many messages of that run have blocks, and the last of them. */
  private builtCount = 0;
  private lastBuilt: TranscriptMessage | undefined;
  /** True while the saved conversation is read and nothing is built yet. */
  private loading = false;
  private expanded = new Set<string>();
  private allExpanded = false;
  /** The tool call the keyboard cursor is on. */
  private selectedToolId: string | undefined;
  private recordId: string | undefined;
  private version = "";
  private messageCount = 0;
  private seenMessages = 0;
  private readonly builtinTools: Record<string, ToolDrawing>;

  scrollTop = 0;
  following = true;
  private lineCount = 0;
  page = 1;

  private readonly tui: TUI;
  private readonly theme: Theme;
  private readonly manager: SubagentManager;
  private readonly cwd: string;

  constructor(tui: TUI, theme: Theme, manager: SubagentManager, cwd: string) {
    this.tui = tui;
    this.theme = theme;
    this.manager = manager;
    this.cwd = cwd;
    // Finished agents have no live tools, so their calls use Pi's built-in renderers when possible.
    this.builtinTools = {
      read: createReadToolDefinition(cwd),
      bash: createBashToolDefinition(cwd),
      edit: createEditToolDefinition(cwd),
      write: createWriteToolDefinition(cwd),
      grep: createGrepToolDefinition(cwd),
      find: createFindToolDefinition(cwd),
      ls: createLsToolDefinition(cwd),
    };
  }

  /** New messages that arrived while scrolled up. */
  get unseen(): number {
    return Math.max(0, this.messageCount - this.seenMessages);
  }

  /** Adds components for new messages, or rebuilds them for another agent, run, or compaction. */
  sync(record: SubagentRecord | undefined): void {
    if (record?.id !== this.recordId) {
      this.recordId = record?.id;
      this.version = "";
      this.following = true;
      this.scrollTop = 0;
      this.expanded.clear();
      this.allExpanded = false;
      this.selectedToolId = undefined;
    }
    if (!record) {
      this.clearBlocks();
      this.loading = false;
      this.messageCount = this.seenMessages = 0;
      return;
    }
    const run = `${record.id}:${record.run}`;
    const messages = this.manager.transcript(record);
    if (!messages) {
      // The saved conversation is still being read. What is already shown of this run stays.
      if (this.builtRun !== run) {
        this.clearBlocks();
        this.loading = true;
      }
      return;
    }
    this.loading = false;
    const version = `${record.run}:${record.status}:${messages.length}:${record.turns}:${record.toolUses}`;
    if (version === this.version) return;
    this.version = version;
    const appended =
      this.builtRun === run &&
      messages.length >= this.builtCount &&
      sameMessage(messages[this.builtCount - 1], this.lastBuilt);
    if (!appended) {
      this.clearBlocks();
      this.builtRun = run;
    }
    this.append(record, messages.slice(this.builtCount));
    this.builtCount = messages.length;
    this.lastBuilt = messages.at(-1);
    this.messageCount = messages.length;
    if (this.following) this.seenMessages = this.messageCount;
  }

  private clearBlocks(): void {
    this.blocks = [];
    this.tools.clear();
    this.builtRun = undefined;
    this.builtCount = 0;
    this.lastBuilt = undefined;
  }

  /** Adds components for messages after the ones already built. Results go to their tool calls. */
  private append(record: SubagentRecord, messages: readonly TranscriptMessage[]): void {
    const markdownTheme = getMarkdownTheme();
    for (const message of messages) {
      if (message.role === "user") {
        const text = cleanSubagentText(subagentMessageText(message.content));
        if (text.trim())
          this.blocks.push({ component: new UserMessageComponent(text, markdownTheme) });
      } else if (message.role === "assistant") {
        const content = message.content.map((part) =>
          part.type === "text"
            ? { ...part, text: cleanSubagentText(part.text) }
            : part.type === "thinking"
              ? { ...part, thinking: cleanSubagentText(part.thinking) }
              : part,
        );
        if (content.some((part) => part.type !== "toolCall")) {
          this.blocks.push({
            component: new AssistantMessageComponent({ ...message, content }, false, markdownTheme),
          });
        }
        for (const part of message.content) {
          if (part.type !== "toolCall") continue;
          const definition =
            this.manager.toolDefinition(record, part.name) ?? this.builtinTools[part.name];
          // Arguments come from the agent's model, and renderers print them as they are.
          const tool = new ToolExecutionComponent(
            cleanSubagentText(part.name),
            part.id,
            cleanSubagentValue(part.arguments),
            {},
            definition,
            this.tui,
            this.cwd,
          );
          tool.markExecutionStarted();
          tool.setArgsComplete();
          tool.setExpanded(this.allExpanded || this.expanded.has(part.id));
          this.tools.set(part.id, tool);
          this.blocks.push({ component: tool, toolCallId: part.id });
        }
      } else if (message.role === "toolResult") {
        this.tools.get(message.toolCallId)?.updateResult(
          {
            content: message.content.map((part) =>
              part.type === "text" ? { ...part, text: cleanSubagentText(part.text) } : part,
            ),
            details: cleanSubagentValue(message.details),
            isError: message.isError,
            durationMs: message.durationMs,
          },
          false,
        );
      } else if (message.role === "custom" && message.display) {
        const text = cleanSubagentText(subagentMessageText(message.content));
        if (text.trim())
          this.blocks.push({ component: new Text(this.theme.fg("muted", text), 1, 0) });
      }
    }
  }

  /** Expands or collapses every tool call, from Pi's expand key. */
  toggleAllTools(): void {
    this.allExpanded = !this.allExpanded;
    this.expanded.clear();
    for (const tool of this.tools.values()) tool.setExpanded(this.allExpanded);
  }

  /** Moves the tool cursor to the next (1) or previous (-1) tool call and scrolls it into view. */
  selectTool(delta: 1 | -1): void {
    const ids = [...this.tools.keys()];
    const current = this.selectedToolId ? ids.indexOf(this.selectedToolId) : -1;
    let next = Math.max(0, Math.min(ids.length - 1, current + delta));
    if (current < 0) {
      // The cursor starts on the first tool call in view, where the reader is looking.
      const inView = this.toolRows.find(
        (row) => row.end > this.scrollTop && row.start < this.scrollTop + this.page,
      );
      next = inView ? ids.indexOf(inView.toolCallId) : delta > 0 ? 0 : ids.length - 1;
    }
    this.selectedToolId = ids[next];
    const row = this.toolRows.find((candidate) => candidate.toolCallId === this.selectedToolId);
    // The cursor mark is on the line above the call.
    const hidden = row && (row.start - 1 < this.scrollTop || row.end > this.scrollTop + this.page);
    if (row && hidden) this.scrollTo(row.start - 1);
  }

  /** Expands or collapses the tool call under the cursor. */
  toggleSelectedTool(): boolean {
    if (!this.selectedToolId) return false;
    // Stop following, so the call stays in view while its height changes.
    this.following = false;
    return this.toggleTool(this.selectedToolId);
  }

  private toggleTool(toolCallId: string): boolean {
    const tool = this.tools.get(toolCallId);
    if (!tool) return false;
    const open = this.allExpanded || this.expanded.has(toolCallId);
    if (this.allExpanded) {
      // Collapsing one call after expanding all keeps the others open.
      this.allExpanded = false;
      for (const id of this.tools.keys()) this.expanded.add(id);
    }
    if (open) this.expanded.delete(toolCallId);
    else this.expanded.add(toolCallId);
    tool.setExpanded(!open);
    return true;
  }

  scrollTo(top: number): void {
    const maxScroll = Math.max(0, this.lineCount - this.page);
    this.scrollTop = Math.max(0, Math.min(maxScroll, top));
    this.following = this.scrollTop >= maxScroll;
    if (this.following) this.seenMessages = this.messageCount;
  }

  scrollBy(delta: number): void {
    this.scrollTo(this.scrollTop + delta);
  }

  /** Jumps to the end and follows new output again (End). */
  follow(): void {
    this.following = true;
    this.scrollTo(Number.MAX_SAFE_INTEGER);
  }

  /** The lines a block draws, without OSC sequences. They are cleaned only when they change. */
  private blockLines(block: Block, width: number): readonly string[] {
    const source = block.component.render(width);
    const drawn = block.drawn;
    if (drawn?.source === source) return drawn.lines;
    // Some tool renderers return a new array on every frame, often with the same lines.
    if (drawn && sameLines(drawn.source, source)) {
      drawn.source = source;
      return drawn.lines;
    }
    const lines = source.map((line) => line.replace(OSC_SEQUENCES, ""));
    block.drawn = { source, lines };
    return lines;
  }

  /** Every block's lines with separators. Laid out again only when some block's lines change. */
  private layOut(width: number): Layout {
    const parts = this.blocks.map((block) => this.blockLines(block, width));
    const previous = this.layout;
    if (
      previous?.width === width &&
      previous.selectedToolId === this.selectedToolId &&
      previous.blocks === this.blocks &&
      previous.parts.length === parts.length &&
      parts.every((part, index) => part === previous.parts[index])
    ) {
      return previous;
    }
    const lines: string[] = [];
    const toolRows: ToolRow[] = [];
    this.blocks.forEach((block, index) => {
      // The line above a block separates it from the block before. On the selected tool call it
      // holds the cursor mark.
      const selected = block.toolCallId !== undefined && block.toolCallId === this.selectedToolId;
      if (selected) lines.push(this.theme.fg("accent", "› selected tool call"));
      else if (lines.length) lines.push("");
      const start = lines.length;
      for (const line of parts[index] ?? []) lines.push(line);
      if (block.toolCallId)
        toolRows.push({ start, end: lines.length, toolCallId: block.toolCallId });
    });
    this.layout = {
      width,
      selectedToolId: this.selectedToolId,
      blocks: this.blocks,
      parts,
      lines,
      toolRows,
    };
    return this.layout;
  }

  /** Renders exactly `height` lines. The last column is the scrollbar. */
  render(width: number, height: number): string[] {
    const contentWidth = Math.max(1, width - 1);
    const layout = this.layOut(contentWidth);
    this.toolRows = layout.toolRows;
    const placeholder = this.loading ? "Loading conversation…" : "No messages yet.";
    const lines = layout.lines.length ? layout.lines : [this.theme.fg("dim", placeholder)];

    const marker = !this.following && this.unseen > 0;
    this.page = Math.max(1, height - (marker ? 1 : 0));
    this.lineCount = lines.length;
    const maxScroll = Math.max(0, this.lineCount - this.page);
    this.scrollTop = this.following ? maxScroll : Math.min(this.scrollTop, maxScroll);
    const thumbHeight = Math.max(
      1,
      Math.floor((this.page * this.page) / Math.max(this.page, this.lineCount)),
    );
    const thumbTop =
      maxScroll > 0 ? Math.round((this.scrollTop / maxScroll) * (this.page - thumbHeight)) : 0;

    const visible = lines.slice(this.scrollTop, this.scrollTop + this.page);
    while (visible.length < this.page) visible.push("");
    const rows = visible.map((line, index) => {
      const fitted = truncateToWidth(line, contentWidth, "");
      const padding = " ".repeat(Math.max(0, contentWidth - visibleWidth(fitted)));
      if (maxScroll === 0) return `${fitted}${padding} `;
      const thumb = index >= thumbTop && index < thumbTop + thumbHeight;
      return `${fitted}${padding}${this.theme.fg(thumb ? "scrollbarThumb" : "scrollbarTrack", thumb ? "┃" : "│")}`;
    });
    if (marker) {
      const text = `↓ ${this.unseen} new message${this.unseen === 1 ? "" : "s"} (end to follow)`;
      rows.push(truncateToWidth(this.theme.fg("accent", text), width, ""));
    }
    return rows;
  }

  invalidate(): void {
    this.layout = undefined;
    for (const block of this.blocks) {
      block.component.invalidate();
      block.drawn = undefined;
    }
  }
}
