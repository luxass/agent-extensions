import { CodeLines } from "./components/CodeLines.tsx";
import { CoverLayout } from "./components/CoverLayout.tsx";
import { Dot } from "./components/Dot.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/background-compaction",
  packageName: "@luxass/pi-background-compaction",
  title: "pi-background-compaction",
  description: "Prepare a summary for automatic compaction while Pi keeps working.",
};

export function BackgroundCompactionCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Text value="you › Fix the retry logic and run the test suite." size={17} />
        <Panel style={{ width: 1064 }}>
          <div style={{ display: "flex", flexDirection: "column", padding: "24px", gap: 16 }}>
            <Text value="edit  src/retry.ts" size={16} fill={muted} />
            <CodeLines widths={[356, 492, 288]} />
            <Text value="bash  pnpm test" size={16} />
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "20px 24px",
              borderTop: `1px solid ${border}`,
            }}
          >
            <Dot color={accent} />
            <Text value="Preparing summary in the background…" size={17} fill={accent} />
          </div>
        </Panel>
        <Text
          value="Pi uses the summary when the session reaches the compaction threshold."
          size={14}
          fill={muted}
        />
      </div>
    </CoverLayout>
  );
}
