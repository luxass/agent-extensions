---
"@luxass/pi-session-search": patch
---

Make `/find` and `/find-all` faster on large sessions: the picker reuses its rows between key presses, and opening a match does less work to find it in the transcript.
