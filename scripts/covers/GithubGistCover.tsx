import { CoverLayout } from "./components/CoverLayout.tsx";
import { Dot } from "./components/Dot.tsx";
import { Panel } from "./components/Panel.tsx";
import { Text } from "./components/Text.tsx";
import { accent, border, muted } from "./theme.ts";

export const metadata = {
  directory: "pi/github-gist",
  packageName: "@luxass/pi-github-gist",
  title: "pi-github-gist",
  description: "Browse, read, and edit your GitHub gists in Pi.",
};

export function GithubGistCover() {
  return (
    <CoverLayout {...metadata}>
      <div style={{ display: "flex", flexDirection: "column", padding: "0 36px", gap: 20 }}>
        <Panel>
          <div
            style={{ display: "flex", padding: "12px 22px", borderBottom: `1px solid ${border}` }}
          >
            <Text
              value="Gists · All 12 · Public 3 · Secret 9 · Starred 2"
              size={17}
              fill={accent}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", padding: "18px 22px", gap: 12 }}>
            <Text value="▌ Release checklist for the next version" size={17} fill={accent} />
            <Text value="▌ secret · 2 files · starred · 2h ago" size={17} />
            <Text value="  Shell aliases and fish functions" size={17} fill={muted} />
            <Text value="  public · 1 file · 3d ago" size={17} fill={muted} />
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
              value="Enter Open · e Edit · y Save after review · x Delete"
              size={13}
              fill={muted}
            />
          </div>
        </Panel>
        <Text
          value="/gists uses the GitHub CLI. Edits show a diff before they are saved."
          size={13}
          fill={muted}
        />
      </div>
    </CoverLayout>
  );
}
