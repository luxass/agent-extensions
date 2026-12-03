---
"@luxass/pi-schedule": minor
---

Add `@luxass/pi-schedule`. Ask Pi to run a prompt later or on a repeat. Due jobs start a turn when Pi is idle, wait while it works, and survive `/reload` and `/resume`. `skip_if_late` skips runs that would start too late, such as a merge after Pi was closed. `/schedule` lists and cancels jobs, and the footer counts down to the next one.
