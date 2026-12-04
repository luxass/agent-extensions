import { CoverLayout } from "./components/CoverLayout.tsx";
import { Dot } from "./components/Dot.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi-schedule",
  packageName: "@luxass/pi-schedule",
  title: "pi-schedule",
  description: "Ask Pi to do something later, once or on a repeat.",
};

export function ScheduleCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Text value="you › in 20m, check whether CI on #57 is green" size={16} fill={muted} />
        <Panel>
          <div
            style={{ display: "flex", padding: "12px 22px", borderBottom: `1px solid ${border}` }}
          >
            <Text value="Scheduled jobs · choose one to cancel" size={13} fill={accent} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", padding: "18px 22px", gap: 12 }}>
            <Text
              value="› check-ci · 18:20 (in 12m) · Check whether CI on #57 is green"
              size={17}
              fill={accent}
            />
            <Text
              value="  deploy-log · 18:30 (in 22m) · every 30m · Read the deploy log"
              size={17}
            />
            <Text
              value="  standup · 2026-12-04 09:00 (in 15h) · Draft my standup notes"
              size={17}
              fill={muted}
            />
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "10px 22px",
              borderTop: `1px solid ${border}`,
            }}
          >
            <Dot color={accent} />
            <Text value="check-ci in 12m +2" size={13} fill={muted} />
          </div>
        </Panel>
        <Text
          value="Due jobs arrive in the chat by themselves and wait while Pi works."
          size={13}
          fill={muted}
        />
      </div>
    </CoverLayout>
  );
}
