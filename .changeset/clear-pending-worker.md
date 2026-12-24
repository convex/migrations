---
"@convex-dev/migrations": patch
---

`clearAll` now cancels a migration's pending worker before deleting its row, so
the worker no longer recreates the row and keeps migrating (#103).
