---
"@convex-dev/migrations": patch
---

`runToCompletion` no longer rewinds a migration another runner is advancing, and
returns without running a batch when the migration is already in progress
(#100).
