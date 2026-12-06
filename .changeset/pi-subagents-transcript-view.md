---
"@luxass/pi-subagents": patch
---

Make the `/agents` conversation view fast on long transcripts: new messages no longer redraw the whole conversation, and a finished agent's conversation loads in the background instead of freezing the terminal.
