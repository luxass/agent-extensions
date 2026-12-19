import { CoverLayout } from "./components/CoverLayout.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/worktrees",
  packageName: "@luxass/pi-worktrees",
  title: "pi-worktrees",
  description: "List Git worktrees and create one from a GitHub issue or pull request.",
};

export function WorktreesCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Text value="you › /worktrees" size={16} fill={muted} />
        <Panel>
          <div
            style={{ display: "flex", padding: "12px 22px", borderBottom: `1px solid ${border}` }}
          >
            <Text value="Git worktrees · 3" size={13} fill={accent} />
          </div>
          <div style={{ display: "flex", padding: "16px 22px", gap: 24 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10, width: 320 }}>
              <Text value="main · current" size={17} />
              <Text value="› fix/login-timeout" size={17} fill={accent} />
              <Text value="docs/setup" size={17} />
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <Text value="~/dev/app" size={17} fill={muted} />
              <Text value="~/dev/app.worktrees/login-timeout" size={17} fill={accent} />
              <Text value="~/dev/app.worktrees/setup" size={17} fill={muted} />
            </div>
          </div>
          <div style={{ display: "flex", padding: "10px 22px", borderTop: `1px solid ${border}` }}>
            <Text value="Create from GitHub issue · Create from PR" size={14} />
          </div>
        </Panel>
        <Text value="Open the selected worktree in Rex (optional)" size={13} fill={muted} />
      </div>
    </CoverLayout>
  );
}
