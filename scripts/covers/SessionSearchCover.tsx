import { CoverLayout } from "./components/CoverLayout.tsx";
import { Dot } from "./components/Dot.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/session-search",
  packageName: "@luxass/pi-session-search",
  title: "pi-session-search",
  description: "Find any message in your Pi sessions, then jump to it.",
};

export function SessionSearchCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Panel>
          <div
            style={{ display: "flex", padding: "12px 22px", borderBottom: `1px solid ${border}` }}
          >
            <Text value="› t:bash retry" size={17} fill={accent} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", padding: "18px 22px", gap: 12 }}>
            <Text
              value="› call bash · deploy-api · pnpm test --retry 3 · 2h"
              size={17}
              fill={accent}
            />
            <Text value="  result bash · ~/dots · retrying in 5s (2/3) · 1d" size={17} />
            <Text
              value="  call bash · deploy-api · branch · curl --retry 5 … · 3d"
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
            <Text
              value="All sessions · 3 matches · Tab role · Ctrl-S scope"
              size={13}
              fill={muted}
            />
          </div>
        </Panel>
        <Text
          value="/find searches this session. /find-all searches every session on this machine."
          size={13}
          fill={muted}
        />
      </div>
    </CoverLayout>
  );
}
