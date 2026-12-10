---
"@convex-dev/migrations": patch
---

A dry run of a migration that is already done now throws the `DRY RUN` error
with the migration's status, which the runner reports, instead of an internal
error (#102).
