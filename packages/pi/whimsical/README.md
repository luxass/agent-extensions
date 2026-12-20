# @luxass/pi-whimsical

Give [Pi](https://pi.dev) a rotating working message. Expect coding jokes, short wizard stories, and the occasional reply from General Kenobi.

## Install

```sh
pi install npm:@luxass/pi-whimsical
```

## Use

Start a conversation. Whimsical picks a message at the start of each turn and clears it when the agent stops. Regular messages play in random order without repeats until the pool runs out. Some stories continue over two or three turns.

Whimsical uses tool names, error flags, and token counts. It does not read prompt text or tool output, make network requests, or save history. Starting another session or reloading Pi resets the rotation and counters.

## Settings

Add a `whimsical` object to `~/.pi/agent/settings.json` and run `/reload`. Only include the settings you want to change.

| Setting      | Default | What it controls                                                                           |
| ------------ | ------- | ------------------------------------------------------------------------------------------ |
| `context`    | `true`  | Messages based on how full the model’s context window is.                                  |
| `milestones` | `true`  | Turn counts and token milestones up to one million tokens.                                 |
| `events`     | `true`  | Reactions to session resumes, model changes, compaction, tool activity, and long sessions. |
| `stories`    | `true`  | Short stories that continue across two or three turns.                                     |
| `starWars`   | `true`  | Star Wars lines and the two-part greeting (requires `stories`).                            |
