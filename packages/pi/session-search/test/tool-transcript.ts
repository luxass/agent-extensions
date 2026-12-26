import type { TUI } from "@earendil-works/pi-tui";

interface ToolRows {
  toolCallId: string;
  messageRows: string[];
  collapsed: string[];
  expanded: string[];
  componentCanExpand?: boolean;
}

/**
 * Pi rebuilds the layout after expansion. Expose both layouts through the same scroll view.
 */
export function toolTranscript({
  toolCallId,
  messageRows,
  collapsed,
  expanded,
  componentCanExpand = true,
}: ToolRows) {
  let scrolledTo: number | undefined;
  const scrollView = {
    scrollTo(row: number) {
      scrolledTo = row;
    },
  };
  const message = { messageId: "a1" };
  function setExpanded(value: boolean) {
    tool.expanded = value;
  }
  const tool = { toolCallId, expanded: false, ...(componentCanExpand && { setExpanded }) };
  const tui = {
    mode: "fullscreen",
    requestRender() {},
    get currentLayout() {
      const toolRows = tool.expanded ? expanded : collapsed;
      const lines = [...messageRows, ...toolRows];
      const component = {
        childLines: { children: [message, tool], parts: [messageRows, toolRows], lines },
      };
      const view = {
        scrollView,
        scrollContentLines: lines,
        children: [{ component, children: [] }],
      };
      return { primaryScrollView: scrollView, root: { children: [view] } };
    },
  };
  return { tui: tui as unknown as TUI, tool, scrolledTo: () => scrolledTo, setExpanded };
}
