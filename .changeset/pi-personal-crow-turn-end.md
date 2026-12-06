---
"@luxass/pi-personal": patch
---

Make Crow's proactive compaction check cheap on every turn, even in long sessions, by skipping turns without tool calls and rereading settings only when they change.
