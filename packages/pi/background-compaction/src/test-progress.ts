import type { CompactionResult, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { buildSessionProjection, estimateTokens } from "@earendil-works/pi-coding-agent";

const widget = "background-compaction-test";

export function clearTestProgress(ctx: ExtensionContext) {
  if (ctx.mode === "tui") ctx.ui.setWidget(widget, undefined);
}

// Use the same estimate at all four points. Pi's provider usage includes
// tools and instructions and is unknown immediately after compaction.
function snapshot(ctx: ExtensionContext) {
  const projection = buildSessionProjection(ctx.sessionManager.getBranch());
  const ids = projection.entries
    .filter((entry) => entry.messages.some((message) => message.role !== "system"))
    .map((entry) => entry.sourceEntry.id);
  const tokens = projection.messages.reduce(
    (total, message) => total + (message.role === "system" ? 0 : estimateTokens(message)),
    0,
  );
  return {
    ids,
    size: `${ids.length} entries · ~${tokens} tok`,
    first: projection.entries[0]?.sourceEntry,
  };
}

export function startTestProgress(ctx: ExtensionContext, applyAt: number, anchor: string) {
  const initial = snapshot(ctx);
  const lines = [
    `1 Before prepare  ${initial.size} · keep from ${anchor}`,
    "2 After prepare   Writing summary…",
    `3 Before apply    Send another message (target: ${applyAt} tokens)`,
    "4 After apply     Not applied",
  ];
  function draw() {
    ctx.ui.setWidget(widget, [...lines]);
  }
  draw();
  let later: string[] = [];
  return {
    ready(summary: string) {
      const current = snapshot(ctx);
      const intact = initial.ids.every((id, index) => current.ids[index] === id);
      lines[1] = `2 After prepare   ${current.size} · ${intact ? "original intact" : "history changed"} · ${summary.length} chars`;
      draw();
    },
    beforeApply() {
      const current = snapshot(ctx);
      later = current.ids.slice(initial.ids.length);
      lines[2] = `3 Before apply    ${current.size} · ${later.length} new since snapshot`;
      draw();
    },
    afterApply(result: CompactionResult) {
      const current = snapshot(ctx);
      const entry = current.first;
      const matches =
        entry?.type === "compaction" &&
        entry.summary === result.summary &&
        entry.firstKeptEntryId === anchor;
      const retained = new Set(current.ids);
      const kept = later.filter((id) => retained.has(id)).length;
      const verified = matches && kept === later.length;
      lines[3] = `4 After apply     ${current.size} · ${verified ? "✓ verified" : "not verified"} · ${kept}/${later.length} new kept`;
      draw();
    },
    failed() {
      lines[3] = "4 After apply     Test stopped · no verified summary";
      draw();
    },
  };
}
