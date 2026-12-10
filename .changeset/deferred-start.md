---
"@convex-dev/migrations": patch
---

`runOne` and `runSerially` take `defer: true` to record the start and schedule
the first batch instead of running it in the caller's transaction, so a
first-batch failure is saved and shows in `getStatus` (#97).
