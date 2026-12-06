---
"@luxass/opencode-personal": patch
---

Make the worker configuration guard skip shell commands that cannot name `worker-configuration.d.ts`, so large heredocs no longer slow down every permission check.
