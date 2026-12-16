import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  getCapabilities,
  Image,
  isKeyRelease,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

type Render = (signal: AbortSignal) => Promise<{ data: string; mimeType: "image/png" }>;

/** Return false only when the caller should provide an alternative to terminal images. */
export async function showChart(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  render: Render,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (ctx.mode !== "tui" || !getCapabilities().images) return false;

  const shutdown = new AbortController();
  const stop = pi.on("session_shutdown", () => shutdown.abort());
  const lifetime = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
  try {
    const png = await render(lifetime);
    lifetime.throwIfAborted();

    // Use the editor slot. Overlay compositing can split a terminal image sequence.
    await ctx.ui.custom<void>((tui, theme, keys, done) => {
      const close = () => done();
      lifetime.addEventListener("abort", close, { once: true });
      let picture: Image | undefined;
      let height = 0;
      return {
        render(width) {
          const rows = Math.max(1, tui.terminal.rows - 6);
          if (!picture || height !== rows) {
            height = rows;
            picture = new Image(
              png.data,
              png.mimeType,
              { fallbackColor: (text) => theme.fg("muted", text) },
              { maxWidthCells: 136, maxHeightCells: rows, imageId: picture?.getImageId() },
            );
          }
          return [
            ...picture.render(width),
            truncateToWidth(theme.fg("dim", "Esc or q to close"), width),
          ];
        },
        invalidate: () => picture?.invalidate(),
        handleInput(data) {
          if (isKeyRelease(data)) return;
          if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "q")) close();
        },
        dispose: () => lifetime.removeEventListener("abort", close),
      };
    });
    signal?.throwIfAborted();
    return true;
  } catch (error) {
    // A caller must not open a fallback in the next session.
    if (shutdown.signal.aborted) return true;
    throw error;
  } finally {
    stop();
  }
}
