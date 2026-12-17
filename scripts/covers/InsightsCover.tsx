import { CoverLayout } from "./components/CoverLayout.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/insights",
  packageName: "@luxass/pi-insights",
  title: "pi-insights",
  description: "Explore your local Pi session history.",
};

const days = [
  ["Mon", 46],
  ["Tue", 82],
  ["Wed", 59],
  ["Thu", 116],
  ["Fri", 95],
  ["Sat", 23],
  ["Sun", 38],
] as const;

export function InsightsCover() {
  return (
    <CoverLayout {...metadata}>
      <Panel style={{ padding: "28px" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
          <Text value="Session activity · Last 7 days" size={18} fill={accent} />
          <div style={{ display: "flex", gap: 26, alignItems: "flex-end" }}>
            {days.map(([day, height]) => (
              <div
                key={day}
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}
              >
                <div style={{ width: 56, height, backgroundColor: accent, borderRadius: 4 }} />
                <Text value={day} size={16} fill={muted} />
              </div>
            ))}
          </div>
        </div>
      </Panel>
    </CoverLayout>
  );
}
