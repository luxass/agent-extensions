import { CoverLayout } from "./components/CoverLayout.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, ink, muted, paper, surface } from "./theme.ts";

/** Identifies the Pi package and its cover output directory. */
export const metadata = {
  directory: "pi/charts",
  packageName: "@luxass/pi-charts",
  title: "pi-charts",
  description: "Draw inline charts and dashboards with the chart_render codemode tool.",
};

const week = [
  { day: "Mon", minutes: 10, deploys: 4 },
  { day: "Tue", minutes: 8, deploys: 7 },
  { day: "Wed", minutes: 9, deploys: 5 },
  { day: "Thu", minutes: 5, deploys: 9 },
  { day: "Fri", minutes: 6, deploys: 11 },
  { day: "Sat", minutes: 4, deploys: 3 },
  { day: "Sun", minutes: 3, deploys: 2 },
];

const ticks = [12, 8, 4, 0];
const baseline = 156;

function plotY(value: number) {
  return baseline - value * 12;
}

function Plot({ type }: { type: "line" | "bar" }) {
  const isLine = type === "line";
  const background = isLine ? surface : ink;
  const label = isLine ? muted : border;
  const points = week.map(({ day, minutes, deploys }, index) => ({
    day,
    x: 32 + index * 64,
    y: plotY(isLine ? minutes : deploys),
  }));

  return (
    <Panel style={{ padding: 22, gap: 18, background }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Text value={isLine ? "Build time (min)" : "Deploys"} fill={isLine ? ink : paper} />
        <Text value={`${type} mark`} size={13} fill={isLine ? accent : border} />
      </div>
      <div style={{ display: "flex" }}>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            justifyContent: "space-between",
            width: 28,
            height: 168,
            padding: "2px 10px 2px 0",
          }}
        >
          {ticks.map((tick) => (
            <Text key={tick} value={String(tick)} size={13} fill={label} />
          ))}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <svg width="448" height="168" viewBox="0 0 448 168">
            {ticks.map((tick) => (
              <line
                key={tick}
                x1={0}
                x2={448}
                y1={plotY(tick)}
                y2={plotY(tick)}
                stroke={border}
                opacity={isLine ? 1 : 0.2}
              />
            ))}
            {isLine && (
              <polyline
                points={points.map(({ x, y }) => `${x},${y}`).join(" ")}
                fill="none"
                stroke={accent}
                strokeWidth={3}
              />
            )}
            {points.map(({ day, x, y }) =>
              isLine ? (
                <circle
                  key={day}
                  cx={x}
                  cy={y}
                  r={5}
                  fill={surface}
                  stroke={accent}
                  strokeWidth={3}
                />
              ) : (
                <rect
                  key={day}
                  x={x - 16}
                  y={y}
                  width={32}
                  height={baseline - y}
                  rx={3}
                  fill={paper}
                />
              ),
            )}
          </svg>
          <div style={{ display: "flex", justifyContent: "space-around" }}>
            {week.map(({ day }) => (
              <Text key={day} value={day} size={13} fill={label} />
            ))}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** Pairs a light line chart with a dark bar chart for the same week. */
export function ChartsCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Text
          value="you › show this week's build times and deploys by day in a dashboard"
          size={16}
          fill={muted}
        />
        <div style={{ display: "flex", gap: 20 }}>
          <Plot type="line" />
          <Plot type="bar" />
        </div>
      </div>
    </CoverLayout>
  );
}
