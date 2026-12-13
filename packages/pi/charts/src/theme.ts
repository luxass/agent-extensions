import type { Theme } from "@earendil-works/pi-coding-agent";

// The fallback palettes also work outside Pi, for example when a tool runs in print mode.
const palettes = {
  "catppuccin-latte": {
    paper: "#eff1f5",
    ink: "#4c4f69",
    secondary: "#5c5f77",
    rule: "#ccd0da",
    cycle: ["#1e66f5", "#8839ef", "#40a02b", "#fe640b", "#d20f39", "#179299", "#df8e1d", "#ea76cb"],
  },
  "catppuccin-macchiato": {
    paper: "#24273a",
    ink: "#cad3f5",
    secondary: "#a5adcb",
    rule: "#494d64",
    cycle: ["#8aadf4", "#c6a0f6", "#a6da95", "#f5a97f", "#ed8796", "#8bd5ca", "#eed49f", "#f5bde6"],
  },
};

/** Translate Pi's active colors to plotting defaults, with a fallback outside the TUI. */
export function themeSettings(theme?: Theme) {
  const base = theme?.appearance === "light" ? "catppuccin-latte" : "catppuccin-macchiato";
  const { paper, ink, secondary, rule, cycle } = palettes[base];
  function pick(key: keyof Theme["colors"], fallback: string) {
    const color = theme?.colors[key];
    if (color?.kind !== "rgb") return fallback;
    return "#" + [color.r, color.g, color.b].map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  const background = pick("userMessageBg", paper);
  const text = pick("text", ink);
  const tick = pick("muted", secondary);
  const grid = pick("borderMuted", rule);
  return {
    "figure.facecolor": background,
    "axes.facecolor": background,
    "font.family": ["Inter", "DejaVu Sans"],
    "text.color": text,
    "axes.titlecolor": text,
    "axes.titleweight": "bold",
    "axes.titlepad": 12,
    "axes.labelcolor": tick,
    "xtick.color": tick,
    "ytick.color": tick,
    "axes.grid": true,
    "axes.grid.axis": "y",
    "axes.axisbelow": true,
    "axes.spines.top": false,
    "axes.spines.right": false,
    "axes.spines.left": false,
    "axes.edgecolor": grid,
    "grid.color": grid,
    "grid.alpha": 0.55,
    "legend.frameon": false,
    "lines.linewidth": 2,
    "axes.prop_cycle": [
      pick("accent", cycle[0]!),
      pick("syntaxKeyword", cycle[1]!),
      pick("success", cycle[2]!),
      cycle[3]!,
      pick("error", cycle[4]!),
      ...cycle.slice(5),
    ],
  };
}
