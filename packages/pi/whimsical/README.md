# @luxass/pi-whimsical

Give [Pi](https://pi.dev) a rotating working message. Expect coding jokes, short wizard stories, and the occasional reply from General Kenobi.

## Install

```sh
pi install npm:@luxass/pi-whimsical
```

## Use

Start a conversation. Whimsical picks a message at the start of each turn and clears it when the agent stops. Regular messages play in random order without repeats until the pool runs out. Some stories continue over two or three turns.

## Settings

In `~/.pi/agent/settings.json`, set `whimsical.stories` or `whimsical.starWars` to `false` to disable stories or Star Wars messages. Run `/reload` to apply changes.
