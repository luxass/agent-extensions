import { CoverLayout } from "./components/CoverLayout.tsx";
import { Dot } from "./components/Dot.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/git-browse",
  packageName: "@luxass/pi-git-browse",
  title: "pi-git-browse",
  description: "Open or copy GitHub links to files and line ranges from Pi.",
};

export function GitBrowseCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Panel>
          <div
            style={{ display: "flex", padding: "18px 22px", borderBottom: `1px solid ${border}` }}
          >
            <Text value="› /gitbrowse --copy src/index.ts:12-24" size={22} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", padding: "22px", gap: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Dot color={accent} />
              <Text value="Copied GitHub link · branch main" size={16} fill={accent} />
            </div>
            <Text value="https://github.com/acme/app/blob/main/src/index.ts#L12-L24" size={18} />
          </div>
        </Panel>
        <Text value="--permalink pins the link to the current commit." size={14} fill={muted} />
      </div>
    </CoverLayout>
  );
}
