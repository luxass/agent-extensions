import { codingMessages } from "./messages/coding.ts";
import { everydayMessages } from "./messages/everyday.ts";
import { memesMessages } from "./messages/memes.ts";
import { helloThere, starWarsMessages } from "./messages/star-wars.ts";
import { stories } from "./messages/stories.ts";
import { wizardMessages } from "./messages/wizard.ts";
import type { WhimsicalSettings } from "./settings.ts";

export function createRotation(settings: WhimsicalSettings, random: () => number) {
  const entries: (string | string[])[] = [
    ...codingMessages,
    ...everydayMessages,
    ...memesMessages,
    ...wizardMessages,
  ];
  if (settings.starWars) entries.push(...starWarsMessages);
  if (settings.stories) {
    entries.push(...stories);
    if (settings.starWars) entries.push(helloThere);
  }

  const remaining: typeof entries = [];
  const continuation: string[] = [];
  let previous: string | undefined;

  function next() {
    if (!remaining.length) remaining.push(...entries);
    let index = Math.floor(random() * remaining.length);
    // Avoid repeating the last line when a new rotation starts.
    if (remaining[index] === previous) index = (index + 1) % remaining.length;
    const entry = remaining.splice(index, 1)[0]!;
    if (typeof entry === "string") {
      previous = entry;
      return entry;
    }
    continuation.push(...entry.slice(1));
    previous = entry.at(-1);
    return entry[0]!;
  }

  return { next, continueStory: () => continuation.shift() };
}
