import { greeting, seasonalMessages, timeMessages } from "./messages/calendar.ts";
import { contextMessages } from "./messages/context.ts";
import { tokenMilestones, turnMilestones } from "./messages/milestones.ts";
import { createRotation } from "./rotation.ts";
import type { WhimsicalSettings } from "./settings.ts";

interface Turn {
  date: Date;
  tokens?: number;
  contextWindow?: number;
  event?: string;
}

export function createPicker(settings: WhimsicalSettings, random = Math.random) {
  const rotation = createRotation(settings, random);
  let turns = 0;
  let highestMilestone = 0;
  let greetedOn = "";
  let lastSpecial = 0;
  let firstTurnAt: number | undefined;
  let markedHour = false;
  let previous = "";

  function special({ date, tokens, contextWindow, event }: Turn) {
    if (settings.milestones) {
      const anniversary = turnMilestones.get(turns);
      if (anniversary) return anniversary;
    }
    if (settings.holidays && greetedOn !== date.toDateString()) {
      greetedOn = date.toDateString();
      const message = greeting(date, settings.christmas, settings.starWars);
      if (message) return message;
    }
    if (settings.milestones && tokens && tokens > highestMilestone) {
      // A large tool result can cross several thresholds. Only announce the highest one.
      const milestone = tokenMilestones.find(
        ([limit]) => tokens >= limit && limit > highestMilestone,
      );
      if (milestone) {
        highestMilestone = milestone[0];
        return milestone[1];
      }
    }
    if (settings.events && event) return event;
    if (
      settings.events &&
      !markedHour &&
      firstTurnAt !== undefined &&
      date.getTime() - firstTurnAt >= 3_600_000
    ) {
      markedHour = true;
      return "Turning the hourglass over...";
    }

    // Keep at least two ordinary turns between incidental messages.
    if (turns - lastSpecial < 3) return undefined;
    const roll = random();
    const choices: string[] = [];
    if (roll < 0.2) {
      if (settings.context && tokens && tokens > 0 && contextWindow && contextWindow > 0) {
        const band = Math.floor((tokens / contextWindow) * contextMessages.length);
        choices.push(...contextMessages[Math.min(band, contextMessages.length - 1)]!);
      }
    } else if (roll < 0.3) {
      if (settings.holidays) choices.push(...seasonalMessages(date, settings.christmas));
      if (settings.timeOfDay) choices.push(...timeMessages(date));
    }
    const available = choices.filter((message) => message !== previous);
    return available.length ? available[Math.floor(random() * available.length)] : undefined;
  }

  return (turn: Turn): string => {
    firstTurnAt ??= turn.date.getTime();
    turns++;
    const continuation = rotation.continueStory();
    if (continuation) return continuation;
    const message = special(turn);
    if (message) {
      previous = message;
      lastSpecial = turns;
      return message;
    }
    return rotation.next();
  };
}
