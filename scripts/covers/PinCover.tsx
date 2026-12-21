import { CoverLayout } from "./components/CoverLayout.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/pin",
  packageName: "@luxass/pi-pin",
  title: "pi-pin",
  description: "Pin messages and find them later without leaving your conversation.",
};

export function PinCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Text value="/pins opens Pins · /pin opens Chat" size={16} fill={muted} />
        <Panel style={{ width: 1064 }}>
          <div
            style={{
              display: "flex",
              padding: "12px 22px",
              gap: 22,
              borderBottom: `1px solid ${border}`,
            }}
          >
            <Text value="[Pins]" size={16} fill={accent} />
            <Text value="Chat" size={16} fill={muted} />
          </div>
          <div style={{ display: "flex", padding: "22px", gap: 24 }}>
            <div style={{ display: "flex", flexDirection: "column", width: 400, gap: 14 }}>
              <Text value="Search: release" size={15} fill={muted} />
              <Text value="› Release checklist" size={18} fill={accent} />
              <Text value="Release notes for v2.1" size={18} />
              <Text value="When is the release freeze?" size={18} />
            </div>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                paddingLeft: 24,
                gap: 14,
                borderLeft: `1px solid ${border}`,
              }}
            >
              <Text value="Live preview · read-only" size={15} fill={muted} />
              <Text value="Release checklist" size={18} fill={accent} />
              <Text value="1. Run the tests on Node 24." size={18} />
              <Text value="2. Check the package contents." size={18} />
            </div>
          </div>
          <div style={{ display: "flex", padding: "12px 22px", borderTop: `1px solid ${border}` }}>
            <Text value="↑↓ select · Ctrl+P pin/unpin · Tab switch views" size={14} fill={muted} />
          </div>
        </Panel>
      </div>
    </CoverLayout>
  );
}
