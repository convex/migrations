---
"@convex-dev/migrations": patch
---

`reset: true` on a migration that is in progress now cancels its pending worker
and restarts the migration from the beginning, instead of returning the current
state unchanged (#101).
