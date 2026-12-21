import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

import {
  BackgroundCompactionCover,
  metadata as backgroundCompactionMetadata,
} from "./BackgroundCompactionCover.tsx";
import { BtwCover, metadata as btwMetadata } from "./BtwCover.tsx";
import { ChartsCover, metadata as chartsMetadata } from "./ChartsCover.tsx";
import { CostExplorerCover, metadata as costExplorerMetadata } from "./CostExplorerCover.tsx";
import { loadFonts } from "./fonts.ts";
import { GitBrowseCover, metadata as gitBrowseMetadata } from "./GitBrowseCover.tsx";
import { GithubGistCover, metadata as githubGistMetadata } from "./GithubGistCover.tsx";
import { InsightsCover, metadata as insightsMetadata } from "./InsightsCover.tsx";
import { metadata as personalMetadata, PersonalCover } from "./PersonalCover.tsx";
import { metadata as pinMetadata, PinCover } from "./PinCover.tsx";
import { metadata as questionsMetadata, QuestionsCover } from "./QuestionsCover.tsx";
import { metadata as resourcesMetadata, ResourcesCover } from "./ResourcesCover.tsx";
import { metadata as scheduleMetadata, ScheduleCover } from "./ScheduleCover.tsx";
import { metadata as sessionSearchMetadata, SessionSearchCover } from "./SessionSearchCover.tsx";
import { metadata as subagentsMetadata, SubagentsCover } from "./SubagentsCover.tsx";
import { metadata as voiceMetadata, opencodeMetadata, VoiceCover } from "./VoiceCover.tsx";
import { metadata as whimsicalMetadata, WhimsicalCover } from "./WhimsicalCover.tsx";
import { metadata as worktreesMetadata, WorktreesCover } from "./WorktreesCover.tsx";

const fonts = await loadFonts();
const covers = [
  { metadata: backgroundCompactionMetadata, element: <BackgroundCompactionCover /> },
  { metadata: btwMetadata, element: <BtwCover /> },
  { metadata: pinMetadata, element: <PinCover /> },
  { metadata: questionsMetadata, element: <QuestionsCover /> },
  { metadata: costExplorerMetadata, element: <CostExplorerCover /> },
  { metadata: chartsMetadata, element: <ChartsCover /> },
  { metadata: resourcesMetadata, element: <ResourcesCover /> },
  { metadata: scheduleMetadata, element: <ScheduleCover /> },
  { metadata: sessionSearchMetadata, element: <SessionSearchCover /> },
  { metadata: subagentsMetadata, element: <SubagentsCover /> },
  { metadata: gitBrowseMetadata, element: <GitBrowseCover /> },
  { metadata: githubGistMetadata, element: <GithubGistCover /> },
  { metadata: insightsMetadata, element: <InsightsCover /> },
  { metadata: voiceMetadata, element: <VoiceCover /> },
  { metadata: opencodeMetadata, element: <VoiceCover host="opencode" /> },
  { metadata: personalMetadata, element: <PersonalCover /> },
  { metadata: whimsicalMetadata, element: <WhimsicalCover /> },
  { metadata: worktreesMetadata, element: <WorktreesCover /> },
];

for (const { metadata, element } of covers) {
  const svg = await satori(element, { width: 1280, height: 800, fonts });
  const docsDir = new URL(`../../../packages/${metadata.directory}/docs/`, import.meta.url);
  const pngOutput = new URL("cover.png", docsDir);
  await mkdir(docsDir, { recursive: true });
  await writeFile(pngOutput, new Resvg(svg).render().asPng());
  process.stdout.write(`Generated ${fileURLToPath(pngOutput)}\n`);
}
